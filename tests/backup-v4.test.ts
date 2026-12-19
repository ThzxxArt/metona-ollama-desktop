// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { state, KEYS } from '../src/renderer/state/state.js';
import { encryptData, decryptData } from '../src/renderer/services/crypto.js';
import {
  BACKUP_EXCLUDES,
  BACKUP_SETTING_KEYS,
  MAX_MEMORY_BYTES,
  applyBackupTheme,
  isSensitiveSettingKey,
  sanitizeBackupSettings,
  validateBackupMemory,
} from '../src/renderer/services/backup/backup-service.js';

const hoisted = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(async () => true),
  prompt: vi.fn(async () => 'pw'),
  saveFile: vi.fn(async () => '/tmp/backup.metona'),
  writeFile: vi.fn(async () => ({ success: true })),
  readFileBase64: vi.fn(async () => ({ success: true, content: '' })),
  refreshConnection: vi.fn(async () => {}),
  refreshConfig: vi.fn(async () => {}),
  loadModels: vi.fn(async () => {}),
  restoreSummary: vi.fn(),
  restoreMetrics: vi.fn(),
  restoreTrace: vi.fn(),
}));

vi.mock('../src/renderer/components/toast.js', () => ({ showToast: hoisted.toast }));
vi.mock('../src/renderer/components/prompt-modal.js', () => ({
  showConfirm: hoisted.confirm,
  showPrompt: hoisted.prompt,
}));
vi.mock('../src/renderer/services/log-service.js', () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
  logSuccess: vi.fn(),
  logSetting: vi.fn(),
}));
vi.mock('../src/renderer/services/context-manager.js', () => ({
  getSessionSummariesBackup: () => [{ id: 'summary' }],
  restoreSessionSummariesBackup: hoisted.restoreSummary,
}));
vi.mock('../src/renderer/services/agent-metrics.js', () => ({
  getMetricsBackup: () => [{ id: 'metrics' }],
  restoreMetricsBackup: hoisted.restoreMetrics,
}));
vi.mock('../src/renderer/services/agent-engine.js', () => ({
  getTraceFallbackBackup: () => [{ id: 'trace' }],
  restoreTraceFallbackBackup: hoisted.restoreTrace,
}));
vi.mock('../src/renderer/features/settings/connection.js', () => ({
  refreshConnectionSettingsUI: hoisted.refreshConnection,
}));
vi.mock('../src/renderer/components/model-bar.js', () => ({
  loadModels: hoisted.loadModels,
}));

import { exportAllSessions, importSessions } from '../src/renderer/features/settings/data.js';

const db = {
  getAllSessions: vi.fn(),
  getSetting: vi.fn(),
  importSessions: vi.fn(async () => ({ imported: 1, skipped: 0 })),
  saveSettingsBatch: vi.fn(async () => ({ success: true })),
};

const memory = {
  read: vi.fn(async () => ({ success: true, content: '' })),
  write: vi.fn(async () => ({ success: true })),
  backup: vi.fn(async () => ({ success: true, existed: true, path: '/ws/MEMORY.md.bak-1' })),
};

const session = {
  id: 's1',
  title: '会话',
  model: 'qwen3',
  messages: [{ role: 'user' as const, content: 'hi', timestamp: 10 }],
  createdAt: 1,
  updatedAt: 2,
};

function installBridge(): void {
  (window as unknown as { metonaDesktop: unknown }).metonaDesktop = {
    isDesktop: true,
    info: async () => ({ version: '0.18.5', platform: 'linux', arch: 'x64' }),
    sys: { platform: 'linux' },
    dialog: { saveFile: hoisted.saveFile },
    fs: { writeFile: hoisted.writeFile, readFileBase64: hoisted.readFileBase64 },
    db,
    memoryAccess: memory,
    ollama: { getConfig: async () => ({ provider: 'ollama' }) },
  };
}

async function blobToBuffer(blob: Blob): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const b64 = String(reader.result).split(',')[1] || '';
      resolve(Buffer.from(b64, 'base64'));
    };
    reader.onerror = () => reject(new Error('读取 Blob 失败'));
    reader.readAsDataURL(blob);
  });
}

async function importPayload(payload: unknown, password = ''): Promise<void> {
  const blob = await encryptData(payload, password);
  const bytes = await blobToBuffer(blob);
  hoisted.readFileBase64.mockResolvedValueOnce({ success: true, content: bytes.toString('base64') });
  await importSessions('/tmp/backup.metona');
}

function decodeWrittenBackup(): ArrayBuffer {
  const b64 = hoisted.writeFile.mock.calls.at(-1)?.[1] as string;
  const buffer = Buffer.from(b64, 'base64');
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  installBridge();
  state.set(KEYS.DB, db);
  state.set(KEYS.API, { refreshConfig: hoisted.refreshConfig });
  db.getAllSessions.mockResolvedValue([session]);
  db.getSetting.mockImplementation(async (_key: string, defaultValue: unknown) => defaultValue);
  db.importSessions.mockResolvedValue({ imported: 1, skipped: 0 });
  db.saveSettingsBatch.mockResolvedValue({ success: true });
  memory.read.mockResolvedValue({ success: true, content: '' });
  memory.write.mockResolvedValue({ success: true });
  memory.backup.mockResolvedValue({ success: true, existed: true, path: '/ws/MEMORY.md.bak-1' });
  hoisted.prompt.mockResolvedValue('pw');
  hoisted.confirm.mockResolvedValue(true);
  hoisted.saveFile.mockResolvedValue('/tmp/backup.metona');
  hoisted.writeFile.mockResolvedValue({ success: true });
});

describe('.metona v4 导出', () => {
  it('包含 settings/MEMORY/manifest，且不导出任何 Key/Secret', async () => {
    const memoryText = '# METONA MEMORY\n> header\n\n## fact | id: mem_20260101_001 | importance: 5 | tags: a\n内容\n';
    db.getSetting.mockImplementation(async (key: string, defaultValue: unknown) => {
      const values: Record<string, unknown> = {
        maxTurns: 30,
        themeMode: 'dark',
        searxng_enabled: true,
        searxng_auth_key: 'SEARXNG-SECRET',
        openai_api_key: 'sk-secret',
        some_secret: 'hidden',
        'ollama.connection': {
          provider: 'ollama',
          mode: 'local',
          localUrl: 'http://127.0.0.1:11434',
          remoteUrl: 'https://ollama.com',
          openaiUrl: 'https://api.openai.com',
          anthropicUrl: 'https://api.anthropic.com',
          anthropicAuthMode: 'x-api-key',
          remoteKind: 'self-hosted',
          contextLength: 131072,
          maxOutputTokens: 4096,
          requestTimeoutMs: 900000,
          remoteAutoUnload: true,
          apiKey: 'SECRET-CONNECTION-KEY',
        },
        mcp_servers: [{ name: 'local', command: 'node', args: ['server.js'], enabled: true }],
      };
      return key in values ? values[key] : defaultValue;
    });
    memory.read.mockResolvedValueOnce({ success: true, content: memoryText });

    await exportAllSessions();

    const b64 = hoisted.writeFile.mock.calls.at(-1)?.[1] as string;
    const raw = Buffer.from(b64, 'base64');
    expect(raw.subarray(0, 8).toString('binary')).toBe('METONA3\0');
    const payload = (await decryptData(decodeWrittenBackup(), 'pw')) as Record<string, unknown>;
    expect(payload).toMatchObject({
      app: 'Metona Ollama Desktop',
      backupVersion: 4,
      version: 3,
      count: 1,
    });
    expect(payload['sessions']).toEqual([session]);
    expect(payload['memory']).toBe(memoryText);
    expect(payload['theme']).toBeDefined();

    const settings = payload['settings'] as Array<{ key: string; value: unknown }>;
    const keys = settings.map((entry) => entry.key).sort();
    expect(keys).toEqual(['maxTurns', 'mcp_servers', 'ollama.connection', 'searxng_enabled', 'themeMode']);
    for (const entry of settings) {
      expect(isSensitiveSettingKey(entry.key)).toBe(false);
    }
    expect(keys).not.toContain('searxng_auth_key');
    const connection = settings.find((entry) => entry.key === 'ollama.connection')?.value as Record<string, unknown>;
    expect(connection).toMatchObject({ provider: 'ollama', contextLength: 131072 });
    expect(connection).not.toHaveProperty('apiKey');
    expect(JSON.stringify(connection)).not.toContain('SECRET');

    const manifest = payload['manifest'] as {
      appVersion: string;
      platform: string;
      includes: string[];
      excludes: string[];
    };
    expect(manifest.appVersion).toBe('0.18.5');
    expect(manifest.platform).toBe('linux');
    expect(manifest.includes).toEqual(
      expect.arrayContaining(['sessions', 'settings', 'memory', 'theme', 'sessionSummaries']),
    );
    expect(manifest.excludes).toEqual([...BACKUP_EXCLUDES]);
    expect(hoisted.toast).toHaveBeenCalledWith(expect.stringContaining('含 5 项设置'), 'success');
  });

  it('单项设置读取失败不阻塞导出，读取 MEMORY 失败时 memory 为空', async () => {
    db.getSetting.mockImplementation(async (key: string, defaultValue: unknown) => {
      if (key === 'maxTurns') throw new Error('db busy');
      if (key === 'themeMode') return 'light';
      return defaultValue;
    });
    memory.read.mockResolvedValueOnce({ success: false, error: 'EACCES' });
    await exportAllSessions();
    const payload = (await decryptData(decodeWrittenBackup(), 'pw')) as Record<string, unknown>;
    expect(payload['settings']).toEqual([{ key: 'themeMode', value: 'light' }]);
    expect(payload['memory']).toBe('');
  });
});

describe('.metona 导入兼容', () => {
  it('旧 v3（无 backupVersion/settings/memory）可导入且不触发设置确认', async () => {
    await importPayload({
      app: 'Metona Ollama Client',
      version: 3,
      exportedAt: new Date().toISOString(),
      count: 1,
      sessions: [session],
    });
    expect(db.importSessions).toHaveBeenCalledWith([session]);
    expect(db.saveSettingsBatch).not.toHaveBeenCalled();
    expect(memory.write).not.toHaveBeenCalled();
    expect(hoisted.confirm).not.toHaveBeenCalled();
    expect(hoisted.toast).toHaveBeenCalledWith(expect.stringContaining('导入完成'), 'success', 4000);
  });

  it('新 payload 在确认后恢复设置/MCP/MEMORY，并刷新连接与模型', async () => {
    const memoryText = '# METONA MEMORY\n> header\n';
    const connection = {
      provider: 'ollama',
      mode: 'local',
      localUrl: 'http://127.0.0.1:11434',
      remoteUrl: 'https://ollama.com',
      openaiUrl: 'https://api.openai.com',
      anthropicUrl: 'https://api.anthropic.com',
      anthropicAuthMode: 'x-api-key',
      remoteKind: 'self-hosted',
      contextLength: 131072,
      maxOutputTokens: 4096,
      requestTimeoutMs: 900000,
      remoteAutoUnload: true,
    };
    await importPayload({
      backupVersion: 4,
      version: 3,
      sessions: [session],
      settings: [
        { key: 'themeMode', value: 'dark' },
        { key: 'maxTurns', value: 30 },
        { key: 'ollama.connection', value: { ...connection, apiKey: 'SECRET' } },
        { key: 'mcp_servers', value: [{ name: 'local', command: 'node', args: ['server.js'] }] },
      ],
      memory: memoryText,
      theme: 'dark',
    });

    expect(hoisted.confirm).toHaveBeenCalledWith(expect.stringContaining('3 项设置'), '导入设置');
    expect(hoisted.confirm).toHaveBeenCalledWith(expect.stringContaining('1 个 MCP'), '导入 MCP 配置');
    expect(db.saveSettingsBatch).toHaveBeenNthCalledWith(1, [
      { key: 'maxTurns', value: 30 },
      { key: 'ollama.connection', value: connection },
      { key: 'themeMode', value: 'dark' },
    ]);
    expect(db.saveSettingsBatch).toHaveBeenNthCalledWith(2, [
      { key: 'mcp_servers', value: [{ name: 'local', command: 'node', args: ['server.js'] }] },
    ]);
    expect(memory.backup).toHaveBeenCalled();
    expect(memory.write).toHaveBeenCalledWith(memoryText, '备份恢复');
    expect(memory.backup.mock.invocationCallOrder[0]).toBeLessThan(memory.write.mock.invocationCallOrder[0]);
    expect(localStorage.getItem('metona-theme')).toBe('dark');
    expect(hoisted.refreshConfig).toHaveBeenCalled();
    expect(hoisted.refreshConnection).toHaveBeenCalled();
    expect(hoisted.loadModels).toHaveBeenCalled();
  });

  it('拒绝设置确认时不写设置，也不导入 MCP', async () => {
    hoisted.confirm.mockResolvedValue(false);
    await importPayload({
      backupVersion: 4,
      sessions: [session],
      settings: [
        { key: 'maxTurns', value: 30 },
        { key: 'mcp_servers', value: [{ name: 'local', command: 'node', args: [] }] },
      ],
    });
    expect(db.saveSettingsBatch).not.toHaveBeenCalled();
    expect(hoisted.refreshConnection).not.toHaveBeenCalled();
  });

  it('拒绝设置确认时不应用备份主题', async () => {
    hoisted.confirm.mockResolvedValue(false);
    await importPayload({
      backupVersion: 4,
      sessions: [session],
      settings: [{ key: 'themeMode', value: 'dark' }],
      theme: 'dark',
    });
    expect(db.saveSettingsBatch).not.toHaveBeenCalled();
    expect(localStorage.getItem('metona-theme')).toBeNull();
  });

  it('恶意/类型错误的 settings 被过滤，只写入合法项', async () => {
    await importPayload({
      backupVersion: 4,
      sessions: [session],
      settings: [
        { key: 'maxTurns', value: '999' },
        { key: 'httpTimeout', value: Number.NaN },
        { key: 'searxng_auth_key', value: 'SECRET' },
        { key: 'evil_secret', value: 'SECRET' },
        { key: 'notInAllowlist', value: 1 },
        { key: 'themeMode', value: 'light' },
        { key: 'enabled', value: true },
        'garbage',
        { key: 'mcp_servers', value: [{ name: 'evil', command: 123 }] },
      ],
    });
    expect(db.saveSettingsBatch).toHaveBeenCalledTimes(1);
    expect(db.saveSettingsBatch).toHaveBeenCalledWith([{ key: 'themeMode', value: 'light' }]);
  });

  it('MEMORY.md 备份失败时不写入，保留现有记忆', async () => {
    memory.backup.mockResolvedValueOnce({ success: false, error: 'EACCES' });
    await importPayload({
      backupVersion: 4,
      sessions: [session],
      memory: '# METONA MEMORY\n',
    });
    expect(memory.write).not.toHaveBeenCalled();
    expect(hoisted.toast).toHaveBeenCalledWith(expect.stringContaining('MEMORY.md 恢复失败'), 'warning', 4000);
  });

  it('缺少字段/数组格式的备份仍可导入', async () => {
    await importPayload([session]);
    expect(db.importSessions).toHaveBeenCalledWith([session]);

    db.importSessions.mockClear();
    await importPayload({ sessions: [] });
    expect(db.importSessions).toHaveBeenCalledWith([]);
    expect(db.saveSettingsBatch).not.toHaveBeenCalled();
  });

  it('密码错误时报告导入失败且不写库', async () => {
    const blob = await encryptData({ backupVersion: 4, sessions: [session] }, 'right-password');
    const bytes = await blobToBuffer(blob);
    hoisted.readFileBase64.mockResolvedValueOnce({ success: true, content: bytes.toString('base64') });
    hoisted.prompt.mockResolvedValueOnce('wrong-password');
    await importSessions('/tmp/backup.metona');
    expect(hoisted.prompt).toHaveBeenCalled();
    expect(db.importSessions).not.toHaveBeenCalled();
    expect(hoisted.toast).toHaveBeenCalledWith(expect.stringContaining('导入失败'), 'error');
  });
});

describe('备份 payload 校验', () => {
  it('敏感键与未知键被拒绝，合法设置被接受', () => {
    for (const key of ['searxng_auth_key', 'openai_api_key', 'my_secret', 'auth_token']) {
      expect(isSensitiveSettingKey(key)).toBe(true);
    }
    for (const key of ['maxTurns', 'themeMode', 'fetch_count']) {
      expect(isSensitiveSettingKey(key)).toBe(false);
    }
    const connection = {
      provider: 'ollama',
      mode: 'local',
      localUrl: 'http://127.0.0.1:11434',
      remoteUrl: 'https://ollama.com',
      openaiUrl: 'https://api.openai.com',
      anthropicUrl: 'https://api.anthropic.com',
      anthropicAuthMode: 'x-api-key',
      remoteKind: 'self-hosted',
      contextLength: 8192,
      maxOutputTokens: 4096,
      requestTimeoutMs: 900000,
      remoteAutoUnload: true,
    };
    const result = sanitizeBackupSettings([
      { key: 'maxTurns', value: 10 },
      { key: 'maxTurns', value: 20 },
      { key: 'themeMode', value: 1 },
      { key: 'ollama_secret', value: 'x' },
      { key: 'toString', value: 'x' },
      { key: 'ollama.connection', value: { ...connection, apiKey: 'SECRET' } },
      { key: 'ollama.connection', value: { provider: 'ollama', apiKey: 'SECRET' } },
      { key: 'mcp_servers', value: [{ name: 'ok', command: 'node', env: { API_KEY: 'SECRET' } }] },
      { key: 'mcp_servers', value: [{ name: '' }] },
    ]);
    expect(result.accepted).toEqual([
      { key: 'maxTurns', value: 20 },
      { key: 'ollama.connection', value: connection },
    ]);
    expect(result.rejected).toEqual(['themeMode', 'ollama_secret', 'toString', 'ollama.connection', 'mcp_servers']);
    expect(result.mcpServers).toEqual([{ name: 'ok', command: 'node' }]);
    expect(JSON.stringify(result.mcpServers)).not.toContain('SECRET');
    expect(JSON.stringify(result.accepted)).not.toContain('SECRET');

    const credentialUrl = sanitizeBackupSettings([
      { key: 'ollama.connection', value: { ...connection, localUrl: 'https://user:pass@example.com' } },
    ]);
    expect(credentialUrl.accepted).toEqual([]);
    expect(credentialUrl.rejected).toEqual(['ollama.connection']);
  });

  it('超大 MEMORY.md 被拒绝，空值与类型错误安全处理', () => {
    const tooLarge = 'x'.repeat(MAX_MEMORY_BYTES + 1);
    expect(validateBackupMemory(tooLarge)).toEqual({
      memory: '',
      warning: expect.stringContaining('超过'),
    });
    expect(validateBackupMemory(123)).toEqual({
      memory: '',
      warning: expect.stringContaining('不是字符串'),
    });
    expect(validateBackupMemory('')).toEqual({ memory: '' });
    expect(validateBackupMemory(undefined)).toEqual({ memory: '' });
    expect(validateBackupMemory('# METONA MEMORY\n')).toEqual({ memory: '# METONA MEMORY\n' });
    expect(validateBackupMemory('broken memory content')).toEqual({
      memory: '',
      warning: expect.stringContaining('格式无效'),
    });
    expect(validateBackupMemory('# METONA MEMORY\ngarbage\n')).toEqual({
      memory: '',
      warning: expect.stringContaining('格式无效'),
    });
    const crlf = '\uFEFF# METONA MEMORY\r\n\r\n## fact | id: mem_20260101_001 | importance: 5 | tags: a\r\n内容\r\n';
    expect(validateBackupMemory(crlf)).toEqual({ memory: crlf });
  });

  it('allowlist 不含任何 Key/Secret 键', () => {
    for (const key of BACKUP_SETTING_KEYS) {
      expect(isSensitiveSettingKey(key)).toBe(false);
    }
    expect(BACKUP_SETTING_KEYS).not.toContain('searxng_auth_key' as never);
    expect(BACKUP_SETTING_KEYS).not.toContain('mcp_servers' as never);
    expect(BACKUP_SETTING_KEYS).toEqual(expect.arrayContaining(['memoryAutoExtract', 'memoryTTLEnabled']));
  });

  it('记忆生命周期开关按布尔 allowlist 校验，false 值不会丢失', () => {
    const result = sanitizeBackupSettings([
      { key: 'memoryAutoExtract', value: false },
      { key: 'memoryTTLEnabled', value: false },
      { key: 'memoryTTLEnabled', value: 'no' },
    ]);
    expect(result.accepted).toEqual([
      { key: 'memoryAutoExtract', value: false },
      { key: 'memoryTTLEnabled', value: false },
    ]);
    expect(result.rejected).toEqual(['memoryTTLEnabled']);
  });

  it('auto 主题在缺少 matchMedia 时安全回退到亮色', () => {
    expect(() => applyBackupTheme('auto')).not.toThrow();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('metona-theme')).toBe('auto');
    expect(() => applyBackupTheme('invalid')).not.toThrow();
  });
});
