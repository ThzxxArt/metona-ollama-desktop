/**
 * .metona 备份 v4 数据校验与 payload 组装（0.18.5）
 *
 * 文件头仍是 METONA3\0（crypto.ts），payload 在 v3 兼容字段基础上增加：
 * backupVersion: 4、settings allowlist、MEMORY.md 原文、manifest。
 * 任何 key/secret 都不进入备份；导入时逐项校验类型，MCP 配置需二次确认。
 */

import type { ChatDB } from '../../db/chat-db.js';
import type { ChatSession } from '../../types.js';
import { validateMemoryMd } from '../../../shared/memory-format.js';
import { clearMemoryEmbeddingCache, invalidateMemoryCache } from '../memory-service.js';

export const BACKUP_VERSION = 4;
export const LEGACY_PAYLOAD_VERSION = 3;
export const MAX_MEMORY_BYTES = 5 * 1024 * 1024;
const MAX_SETTING_JSON_BYTES = 1024 * 1024;

export const BACKUP_SETTING_KEYS = [
  'selectedModel',
  'themeMode',
  'globalToolMode',
  'maxTurns',
  'httpTimeout',
  'streamTimeout',
  'mcpTimeout',
  'commandTimeout',
  'subAgentMaxPermission',
  'subAgentModel',
  'subAgentMaxLoops',
  'subAgentTimeout',
  'loopWatchdogMs',
  'memoryEmbeddingEnabled',
  'memoryEmbeddingModel',
  'memoryAutoExtract',
  'memoryTTLEnabled',
  'checkUpdates',
  'searxng_enabled',
  'searxng_url',
  'searxng_engines',
  'searxng_language',
  'searxng_safesearch',
  'searxng_time_range',
  'searxng_max_results',
  'searxng_auth_type',
  'searxng_format',
  'fetch_count',
  'fetch_mode',
] as const;

export type BackedUpSettingKey = (typeof BACKUP_SETTING_KEYS)[number];

export const MCP_SERVERS_SETTING_KEY = 'mcp_servers';
export const OLLAMA_CONNECTION_SETTING_KEY = 'ollama.connection';

export const BACKUP_EXCLUDES = [
  'ollama-secret',
  'llm-openai-secret',
  'llm-anthropic-secret',
  'searxng_auth_key',
] as const;

type SettingValueType = 'string' | 'number' | 'boolean';

const SETTING_VALUE_TYPES: Record<BackedUpSettingKey, SettingValueType> = {
  selectedModel: 'string',
  themeMode: 'string',
  globalToolMode: 'string',
  maxTurns: 'number',
  httpTimeout: 'number',
  streamTimeout: 'number',
  mcpTimeout: 'number',
  commandTimeout: 'number',
  subAgentMaxPermission: 'string',
  subAgentModel: 'string',
  subAgentMaxLoops: 'number',
  subAgentTimeout: 'number',
  loopWatchdogMs: 'number',
  memoryEmbeddingEnabled: 'boolean',
  memoryEmbeddingModel: 'string',
  memoryAutoExtract: 'boolean',
  memoryTTLEnabled: 'boolean',
  checkUpdates: 'boolean',
  searxng_enabled: 'boolean',
  searxng_url: 'string',
  searxng_engines: 'string',
  searxng_language: 'string',
  searxng_safesearch: 'number',
  searxng_time_range: 'string',
  searxng_max_results: 'number',
  searxng_auth_type: 'string',
  searxng_format: 'string',
  fetch_count: 'number',
  fetch_mode: 'string',
};

export interface BackupSetting {
  key: string;
  value: unknown;
}

export interface BackupManifest {
  appVersion: string;
  platform: string;
  includes: string[];
  excludes: string[];
}

export interface BackupPayload {
  app: string;
  backupVersion: number;
  version: number;
  exportedAt: string;
  count: number;
  sessions: ChatSession[];
  sessionSummaries: unknown[];
  metricsHistory: unknown[];
  traceFallback: unknown[];
  theme: string;
  settings: BackupSetting[];
  memory: string;
  manifest: BackupManifest;
}

export interface BackupPayloadInput {
  sessions: ChatSession[];
  sessionSummaries: unknown[];
  metricsHistory: unknown[];
  traceFallback: unknown[];
  theme: string;
  settings: BackupSetting[];
  memory: string;
  appVersion: string;
  platform: string;
}

export interface SanitizedSettings {
  accepted: BackupSetting[];
  rejected: string[];
  /** MCP 配置单独返回，导入前必须二次确认 */
  mcpServers?: unknown[];
}

/**
 * 敏感键判定（防御性过滤）。正常导出只从 allowlist 读取，这里是第二道闸门：
 * 即使未来有人把敏感键加进 allowlist，也不会进入备份。
 */
export function isSensitiveSettingKey(key: string): boolean {
  const normalized = key.toLowerCase();
  if (normalized === 'searxng_auth_key') return true;
  if (normalized.includes('secret')) return true;
  if (normalized.includes('password') || normalized.includes('credential')) return true;
  if (normalized.includes('api_key') || normalized.includes('apikey') || normalized.includes('auth_key')) return true;
  if (/(^|[._-])(key|token)([._-]|$)/.test(normalized)) return true;
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidMcpServerEntry(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 256) return false;
  if (value.command !== undefined && typeof value.command !== 'string') return false;
  if (value.args !== undefined && !Array.isArray(value.args)) return false;
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false;
  if (value.description !== undefined && typeof value.description !== 'string') return false;
  return true;
}

function isValidMcpServers(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length <= 100 && value.every(isValidMcpServerEntry);
}

/**
 * 只保留 MCP 配置的已知安全字段。
 * 恶意/未来配置里的 env、headers、token 等一律不进入备份，也不随导入写回。
 */
function normalizeMcpServers(value: unknown): unknown[] | undefined {
  if (!isValidMcpServers(value)) return undefined;
  return value.map((server) => {
    const entry = server as Record<string, unknown>;
    return {
      name: entry['name'],
      ...(typeof entry['command'] === 'string' && { command: entry['command'] }),
      ...(Array.isArray(entry['args']) && {
        args: entry['args'].filter((arg): arg is string => typeof arg === 'string'),
      }),
      ...(typeof entry['enabled'] === 'boolean' && { enabled: entry['enabled'] }),
      ...(typeof entry['description'] === 'string' && { description: entry['description'] }),
    };
  });
}

const CONNECTION_PROVIDERS = new Set(['ollama', 'openai', 'anthropic']);
const CONNECTION_MODES = new Set(['local', 'remote']);
const CONNECTION_REMOTE_KINDS = new Set(['cloud', 'self-hosted']);
const CONNECTION_AUTH_MODES = new Set(['x-api-key', 'bearer', 'both']);
const CONNECTION_URL_KEYS = ['localUrl', 'remoteUrl', 'openaiUrl', 'anthropicUrl'] as const;

function isValidConnectionUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    // 账号密码、query/hash 不能进入备份（连接配置本身不应携带凭据）
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

/**
 * 只保留 `ollama.connection` 的已知非敏感字段。
 * 未知字段（包括任何 Key/Secret/env）一律丢弃；任一已知字段类型非法则整体拒绝。
 */
function normalizeConnectionSettings(value: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(value)) return undefined;
  const provider = value['provider'];
  const mode = value['mode'];
  if (typeof provider !== 'string' || !CONNECTION_PROVIDERS.has(provider)) return undefined;
  if (typeof mode !== 'string' || !CONNECTION_MODES.has(mode)) return undefined;

  const result: Record<string, unknown> = { provider, mode };

  for (const key of CONNECTION_URL_KEYS) {
    if (value[key] === undefined) continue;
    if (!isValidConnectionUrl(value[key])) return undefined;
    result[key] = value[key];
  }

  for (const key of ['contextLength', 'maxOutputTokens', 'requestTimeoutMs'] as const) {
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
    result[key] = raw;
  }

  const remoteKind = value['remoteKind'];
  if (remoteKind !== undefined) {
    if (typeof remoteKind !== 'string' || !CONNECTION_REMOTE_KINDS.has(remoteKind)) return undefined;
    result['remoteKind'] = remoteKind;
  }

  const anthropicAuthMode = value['anthropicAuthMode'];
  if (anthropicAuthMode !== undefined) {
    if (typeof anthropicAuthMode !== 'string' || !CONNECTION_AUTH_MODES.has(anthropicAuthMode)) return undefined;
    result['anthropicAuthMode'] = anthropicAuthMode;
  }

  if (value['remoteAutoUnload'] !== undefined) {
    if (typeof value['remoteAutoUnload'] !== 'boolean') return undefined;
    result['remoteAutoUnload'] = value['remoteAutoUnload'];
  }

  return result;
}

export function isValidSettingValue(key: string, value: unknown): boolean {
  if (!Object.prototype.hasOwnProperty.call(SETTING_VALUE_TYPES, key)) return false;
  const expected = SETTING_VALUE_TYPES[key as BackedUpSettingKey];
  if (expected === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expected === 'boolean') return typeof value === 'boolean';
  if (typeof value !== 'string') return false;
  return value.length <= 10_000;
}

/**
 * 校验备份中的 settings：
 * - 只接受 allowlist 中的非敏感键
 * - 逐项校验类型，未知/非法项进入 rejected
 * - mcp_servers 不进入 accepted，由调用方二次确认后单独写入
 */
export function sanitizeBackupSettings(raw: unknown): SanitizedSettings {
  const accepted = new Map<string, BackupSetting>();
  const rejected: string[] = [];
  let mcpServers: unknown[] | undefined;
  if (!Array.isArray(raw)) return { accepted: [], rejected, mcpServers };

  for (const entry of raw) {
    if (!isPlainObject(entry)) {
      rejected.push('(invalid-entry)');
      continue;
    }
    const key = entry['key'];
    if (typeof key !== 'string' || key.length === 0 || key.length > 256) {
      rejected.push('(invalid-key)');
      continue;
    }
    if (key === MCP_SERVERS_SETTING_KEY) {
      const normalized = normalizeMcpServers(entry['value']);
      if (normalized) mcpServers = normalized;
      else rejected.push(key);
      continue;
    }
    if (key === OLLAMA_CONNECTION_SETTING_KEY) {
      const normalized = normalizeConnectionSettings(entry['value']);
      if (normalized) accepted.set(key, { key, value: normalized });
      else rejected.push(key);
      continue;
    }
    if (isSensitiveSettingKey(key)) {
      rejected.push(key);
      continue;
    }
    if (!isValidSettingValue(key, entry['value'])) {
      rejected.push(key);
      continue;
    }
    try {
      if (JSON.stringify(entry['value']).length > MAX_SETTING_JSON_BYTES) {
        rejected.push(key);
        continue;
      }
    } catch {
      rejected.push(key);
      continue;
    }
    accepted.set(key, { key, value: entry['value'] });
  }

  return { accepted: [...accepted.values()].sort((a, b) => a.key.localeCompare(b.key)), rejected, mcpServers };
}

/** 从 SQLite 读取 allowlist 设置；缺失/类型不符的值跳过 */
export async function collectBackupSettings(db: ChatDB): Promise<BackupSetting[]> {
  const settings: BackupSetting[] = [];
  for (const key of BACKUP_SETTING_KEYS) {
    try {
      const value = await db.getSetting<unknown>(key, undefined);
      if (value === undefined || value === null) continue;
      if (!isValidSettingValue(key, value)) continue;
      settings.push({ key, value });
    } catch {
      /* 单个设置读取失败不阻塞备份 */
    }
  }
  try {
    const connection = await db.getSetting<unknown>(OLLAMA_CONNECTION_SETTING_KEY, undefined);
    const normalized = normalizeConnectionSettings(connection);
    if (normalized) settings.push({ key: OLLAMA_CONNECTION_SETTING_KEY, value: normalized });
  } catch {
    /* 连接配置读取失败不阻塞备份 */
  }
  try {
    const mcpServers = await db.getSetting<unknown>(MCP_SERVERS_SETTING_KEY, undefined);
    const normalized = normalizeMcpServers(mcpServers);
    if (normalized) settings.push({ key: MCP_SERVERS_SETTING_KEY, value: normalized });
  } catch {
    /* MCP 配置读取失败不阻塞备份 */
  }
  return settings;
}

/** 组装 v4 payload；保留 version:3 兼容字段，供 0.18.4 忽略新增字段后读取 */
export function createBackupPayload(input: BackupPayloadInput): BackupPayload {
  const includes = ['sessions'];
  if (input.sessionSummaries.length > 0) includes.push('sessionSummaries');
  if (input.metricsHistory.length > 0) includes.push('metricsHistory');
  if (input.traceFallback.length > 0) includes.push('traceFallback');
  if (input.theme) includes.push('theme');
  if (input.settings.length > 0) includes.push('settings');
  if (input.memory.length > 0) includes.push('memory');

  return {
    app: 'Metona Ollama Desktop',
    backupVersion: BACKUP_VERSION,
    version: LEGACY_PAYLOAD_VERSION,
    exportedAt: new Date().toISOString(),
    count: input.sessions.length,
    sessions: input.sessions,
    sessionSummaries: input.sessionSummaries,
    metricsHistory: input.metricsHistory,
    traceFallback: input.traceFallback,
    theme: input.theme,
    settings: input.settings,
    memory: input.memory,
    manifest: {
      appVersion: input.appVersion,
      platform: input.platform,
      includes,
      excludes: [...BACKUP_EXCLUDES],
    },
  };
}

/** 校验 MEMORY.md 原文；memory 为空表示不恢复（缺失/空/超大/类型错误/格式非法） */
export function validateBackupMemory(raw: unknown): { memory: string; warning?: string } {
  if (raw === undefined || raw === null) return { memory: '' };
  if (typeof raw !== 'string') return { memory: '', warning: '备份中的 MEMORY.md 不是字符串，已跳过恢复' };
  if (!raw.trim()) return { memory: '' };
  const bytes = new TextEncoder().encode(raw).length;
  if (bytes > MAX_MEMORY_BYTES) {
    return {
      memory: '',
      warning: `备份中的 MEMORY.md 超过 ${Math.floor(MAX_MEMORY_BYTES / 1024 / 1024)}MB，已跳过恢复`,
    };
  }
  const validation = validateMemoryMd(raw);
  if (!validation.valid) {
    return {
      memory: '',
      warning: `备份中的 MEMORY.md 格式无效，已跳过恢复: ${validation.error || '未知错误'}`,
    };
  }
  return { memory: raw };
}

/** 读取 bridge 中的 MEMORY.md；桥接缺失/读取失败时返回空字符串 */
export async function readMemoryForBackup(): Promise<string> {
  const access = window.metonaDesktop?.memoryAccess;
  if (!access) return '';
  try {
    const result = await access.read();
    return result.success ? result.content || '' : '';
  } catch {
    return '';
  }
}

/**
 * 恢复前备份现有 MEMORY.md 为 MEMORY.md.bak-<ts>。
 * 备份失败时调用方必须放弃写入，避免覆盖用户唯一副本。
 */
export async function backupMemoryBeforeRestore(): Promise<{ path?: string; existed: boolean }> {
  const access = window.metonaDesktop?.memoryAccess;
  if (!access?.backup) throw new Error('当前客户端不支持 MEMORY.md 备份，已取消恢复');
  const result = await access.backup();
  if (!result.success) throw new Error(result.error || '备份 MEMORY.md 失败，已取消恢复');
  return { path: result.path, existed: result.existed === true };
}

export async function writeMemoryFromBackup(memory: string): Promise<void> {
  const access = window.metonaDesktop?.memoryAccess;
  if (!access) throw new Error('当前客户端不支持 MEMORY.md 写入，已取消恢复');
  // 外部恢复绕过了 memory-service 的缓存与写入锁：写入前先丢弃缓存和待写回的访问统计，
  // 失败时也保持缓存失效，避免旧条目覆盖刚恢复的内容。
  invalidateMemoryCache();
  const result = await access.write(memory, '备份恢复');
  if (!result.success) throw new Error(result.error || '写入 MEMORY.md 失败');
  invalidateMemoryCache();
  // 恢复后的 MEMORY.md 可能复用旧 ID 但内容不同，旧 embedding 向量必须全部失效。
  await clearMemoryEmbeddingCache();
}

/** 应用主题（含 auto）；保持与设置面板一致的 data-theme / theme-color 行为 */
export function applyBackupTheme(theme: string): void {
  if (theme !== 'light' && theme !== 'dark' && theme !== 'auto') return;
  try {
    localStorage.setItem('metona-theme', theme);
  } catch {
    /* localStorage 不可用时仅更新 DOM */
  }
  const effective: 'light' | 'dark' =
    theme === 'auto' ? (window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light') : theme;
  document.documentElement.setAttribute('data-theme', effective);
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', effective === 'dark' ? '#1A1B26' : '#FAF7F2');
  }
  const select = document.querySelector('#selectTheme') as HTMLSelectElement | null;
  if (select) select.value = theme;
}

/** 读取应用版本/平台用于 manifest；失败时返回 unknown，不影响导出 */
export async function resolveAppMeta(): Promise<{ appVersion: string; platform: string }> {
  const bridge = window.metonaDesktop;
  let appVersion = 'unknown';
  try {
    const info = await bridge?.info?.();
    if (info?.version) appVersion = info.version;
  } catch {
    /* 忽略 */
  }
  const platform = bridge?.sys?.platform || navigator.platform || 'unknown';
  return { appVersion, platform };
}
