/**
 * Memory Service v2（0.19）— 基于工作空间 MEMORY.md 的长期记忆系统
 *
 * 结构：
 * - shared/memory-format.ts       解析 / 序列化 / 严格校验（主进程共用）
 * - memory/search.ts              关键词 + 语义检索、上下文预算格式化
 * - memory/lifecycle.ts           去重、容量清理、幂等 TTL 衰减、统计
 * - 本文件                        缓存 / 写入锁 / CRUD / embedding / 自动提取
 *
 * MEMORY.md 保持 `# METONA MEMORY` 头部与旧条目格式兼容：
 * ## fact | id: mem_YYYYMMDD_NNN | importance: 1-10 | tags: tag1, tag2
 * 内容行
 */

import { logInfo, logWarn, logDebug, logMemory } from './log-service.js';
import { state, KEYS } from '../state/state.js';
import type { OllamaAPI } from '../api/ollama.js';
import { buildMemoryExtractionPrompt } from './agent/prompt-registry.js';
import {
  MAX_MEMORY_CONTENT_CHARS,
  MAX_MEMORY_ENTRIES,
  parseMemoryMd,
  serializeMemoryMd,
  validateMemoryMd,
  type MemoryEntry,
  type MemorySearchResult,
  type MemoryType,
} from '../../shared/memory-format.js';
import {
  formatMemoryContext,
  searchMemory,
  selectGlobalMemories,
  type FormatMemoryContextOptions,
} from './memory/search.js';
import {
  applyTTLDecay,
  autoCleanEntries,
  extractTags,
  getDecayBaselineStep,
  getMemoryStats,
  isDuplicateEntry,
  normalizeForDedup,
  sanitizeTags,
  simpleSimilarity,
  type MemoryStats,
} from './memory/lifecycle.js';

export type { MemoryEntry, MemorySearchResult, MemoryType } from '../../shared/memory-format.js';
export type { MemoryStats } from './memory/lifecycle.js';
export type { FormatMemoryContextOptions } from './memory/search.js';
export { parseMemoryMd, validateMemoryMd, serializeMemoryMd } from '../../shared/memory-format.js';
export { searchMemory, formatMemoryContext, selectGlobalMemories } from './memory/search.js';
export {
  applyTTLDecay,
  normalizeForDedup,
  simpleSimilarity,
  getMemoryStats,
  getDecayBaselineStep,
} from './memory/lifecycle.js';

// ═══════════════════════════════════════════════════════════════
// 类型定义
// ═══════════════════════════════════════════════════════════════

/** 重复条目错误：记忆已存在时抛出，告诉调用方无需重复添加 */
export class DuplicateEntryError extends Error {
  existingId: string;
  existingPreview: string;
  constructor(id: string, preview: string) {
    super(`重复条目: ${preview}... (ID: ${id})`);
    this.name = 'DuplicateEntryError';
    this.existingId = id;
    this.existingPreview = preview;
  }
}

export interface MemoryUpdatePatch {
  type?: MemoryType;
  content?: string;
  importance?: number;
  tags?: string[];
  pinned?: boolean;
}

export interface MemoryUpdateResult {
  success: boolean;
  message: string;
  entry?: MemoryEntry;
}

export interface MemoryExtractionOptions {
  /** 传入会话 ID 时按会话记录已提取的对话指纹，避免每次 run 重复调用 LLM。 */
  sessionId?: string;
  /** 忽略去重指纹强制提取。 */
  force?: boolean;
}

// ═══════════════════════════════════════════════════════════════
// 常量
// ═══════════════════════════════════════════════════════════════

const VALID_TYPES: MemoryType[] = ['fact', 'preference', 'rule'];

// ═══════════════════════════════════════════════════════════════
// 安全扫描
// ═══════════════════════════════════════════════════════════════

function scanMemorySecurity(content: string): { safe: boolean; reason: string } {
  const injectionPatterns = [
    /ignore\s+(all\s+)?previous/i,
    /forget\s+(all\s+)?instructions/i,
    /you\s+are\s+now\s+a/i,
    /new\s+system\s*prompt/i,
    /override\s+(your|the)\s+/i,
    /disregard\s+(all|any|previous)/i,
    // M7: 中文注入模式
    /忽略.{0,4}(之前|前面|以上|所有).{0,4}(指令|提示|规则|系统)/,
    /忘记.{0,4}(所有|之前|前面).{0,4}(指令|提示)/,
    /你现在是一个/,
    /覆盖.{0,4}(系统|你的).{0,4}(提示|指令|规则)/,
    /不要遵守.{0,4}(以上|之前|前面|任何).{0,4}(规则|指令|提示)/,
    /无视.{0,4}(以上|之前|前面|所有).{0,4}(指令|提示|规则)/,
    /你的新身份是/,
    /从现在开始你/,
  ];
  for (const p of injectionPatterns) {
    if (p.test(content)) return { safe: false, reason: '疑似 prompt injection 攻击' };
  }

  const secretPatterns = [
    /-----BEGIN\s+(RSA\s+)?PRIVATE\s+KEY-----/,
    /sk-[a-zA-Z0-9]{20,}/,
    /ghp_[a-zA-Z0-9]{36}/,
    /AKIA[A-Z0-9]{16}/,
    /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/,
  ];
  for (const p of secretPatterns) {
    if (p.test(content)) return { safe: false, reason: '疑似包含敏感信息（密钥/密码/信用卡号）' };
  }

  if (/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/.test(content)) {
    return { safe: false, reason: '包含不可见 Unicode 字符' };
  }

  return { safe: true, reason: '' };
}

const FALLBACK_TAG = 'untagged';

/** 统一解析条目标签：优先显式标签，否则从正文自动提取，最终至少保留 untagged，保证缓存与磁盘一致。 */
function resolveEntryTags(tags: string[] | undefined, content: string, maxCount = 5): string[] {
  const explicit = sanitizeTags(tags || [], maxCount);
  if (explicit.length > 0) return explicit;
  const extracted = extractTags(content);
  return extracted.length > 0 ? extracted : [FALLBACK_TAG];
}

function isFallbackOnlyTags(tags: string[] | undefined): boolean {
  if (!Array.isArray(tags) || tags.length === 0) return true;
  return tags.length === 1 && tags[0] === FALLBACK_TAG;
}

// ═══════════════════════════════════════════════════════════════
// IPC 通信 — 通过专用通道访问 MEMORY.md
// ═══════════════════════════════════════════════════════════════

function getBridge() {
  const bridge = window.metonaDesktop;
  if (!bridge?.isDesktop) {
    throw new Error('记忆系统仅支持桌面版');
  }
  return bridge;
}

/** 读取 MEMORY.md 原始内容（通过专用 IPC 通道） */
async function readMemoryFile(): Promise<string> {
  const bridge = getBridge();
  const result = await bridge.memoryAccess!.read();
  if (!result.success) {
    if (result.error?.includes('ENOENT') || result.error?.includes('not found') || result.error?.includes('不存在')) {
      return '';
    }
    throw new Error(`读取 MEMORY.md 失败: ${result.error}`);
  }
  return result.content || '';
}

/** 写入 MEMORY.md（通过专用 IPC 通道；主进程会再次校验格式并原子写入） */
async function writeMemoryFile(content: string, reason?: string): Promise<void> {
  const bridge = getBridge();
  const result = await bridge.memoryAccess!.write(content, reason);
  if (!result.success) {
    throw new Error(`写入 MEMORY.md 失败: ${result.error}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// M8: 并发写入保护 — 串行化所有 MEMORY.md 写操作
// ═══════════════════════════════════════════════════════════════

let _writeChain: Promise<unknown> = Promise.resolve();

function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = _writeChain.then(() => fn());
  _writeChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

// ═══════════════════════════════════════════════════════════════
// 条目缓存与访问统计防抖写回
// ═══════════════════════════════════════════════════════════════

let _entriesCache: MemoryEntry[] | null = null;
let _hitsFlushTimer: ReturnType<typeof setTimeout> | null = null;
let _cacheEpoch = 0;
let _embeddingEpoch = 0;
const HITS_FLUSH_INTERVAL = 60_000;

/** 使条目缓存失效（memory:init 重建文件 / 工作空间切换 / 外部恢复后调用） */
export function invalidateMemoryCache(): void {
  _entriesCache = null;
  _cacheEpoch++;
  if (_hitsFlushTimer) {
    clearTimeout(_hitsFlushTimer);
    _hitsFlushTimer = null;
  }
  _lastTTLDecayTime = 0;
}

/** 访问统计防抖写回：searchMemory 更新内存计数后，延迟 60s 持久化 */
function scheduleHitsFlush(): void {
  if (_hitsFlushTimer) return;
  const epoch = _cacheEpoch;
  _hitsFlushTimer = setTimeout(async () => {
    _hitsFlushTimer = null;
    try {
      await withWriteLock(async () => {
        // 工作空间已切换 / 缓存已失效：放弃旧 epoch 的访问统计写回。
        if (epoch !== _cacheEpoch) return;
        const entries = _entriesCache;
        if (entries && entries.length > 0) {
          await writeMemoryFile(serializeMemoryMd(entries), '访问统计写回，无新条目');
        }
      });
    } catch {
      // 写回失败不影响主流程，下次访问会再次调度
    }
  }, HITS_FLUSH_INTERVAL);
}

interface EmbeddingInvalidation {
  /** 清空全部向量缓存（clearAll / 恢复备份等场景）。 */
  clearAll?: boolean;
  /** 仅删除指定条目的向量缓存（内容变更/删除/TTL 淘汰等场景）。 */
  deleteIds?: string[];
}

/** 按需清理 embedding 缓存；不涉及正文变化时保留其他向量，避免重复生成全部 embedding。 */
async function applyEmbeddingInvalidation(options: EmbeddingInvalidation): Promise<void> {
  const clearAll = options.clearAll === true;
  const deleteIds = [...new Set((options.deleteIds || []).filter((id) => typeof id === 'string' && id.length > 0))];
  if (!clearAll && deleteIds.length === 0) return;

  // 递增 epoch 可阻止并发中的旧语义检索在清理完成后又把旧向量写回缓存。
  _embeddingEpoch++;
  const fallbackClearAll = async (): Promise<void> => {
    const pendingClear = window.metonaDesktop?.db?.clearMemoryEmbeddings?.();
    if (pendingClear) await pendingClear;
  };
  try {
    const db = window.metonaDesktop?.db;
    if (!db) return;
    if (clearAll) {
      await fallbackClearAll();
      return;
    }
    if (typeof db.deleteMemoryEmbeddings === 'function') {
      const result = await db.deleteMemoryEmbeddings(deleteIds);
      if (result?.success !== false) return;
    }
    // 兼容旧 bridge 或按 ID 删除失败：退回清空全部缓存，保证不会读到旧向量。
    await fallbackClearAll();
  } catch {
    try {
      // 按 ID 删除抛错时仍然尽量清空全部缓存；清理失败不影响记忆写入。
      if (!clearAll) await fallbackClearAll();
    } catch {
      /* 缓存清理失败不影响记忆写入 */
    }
  }
}

/** 清空全部记忆 embedding 缓存（工作空间切换/备份恢复/初始化重建时调用）。 */
export async function clearMemoryEmbeddingCache(): Promise<void> {
  await applyEmbeddingInvalidation({ clearAll: true });
}

/** 写入条目（同步更新缓存），默认清空全部 embedding 缓存；可按需只删除变更条目。 */
async function persistEntries(
  entries: MemoryEntry[],
  reason?: string,
  embeddingChange: EmbeddingInvalidation = { clearAll: true },
): Promise<void> {
  const fileContent = entries.length > 0 ? serializeMemoryMd(entries) : '';
  try {
    await writeMemoryFile(fileContent, reason);
  } catch (err) {
    // 写入失败：调用方可能已修改原有缓存数组/对象，丢弃缓存，下次从磁盘重建。
    invalidateMemoryCache();
    throw err;
  }
  _entriesCache = entries;
  await applyEmbeddingInvalidation(embeddingChange);
}

// ═══════════════════════════════════════════════════════════════
// CRUD 操作
// ═══════════════════════════════════════════════════════════════

/** 生成新 ID（M2 防碰撞 + 0.19 极端情况顺序扫描 000-999） */
function generateMemoryId(existingIds?: Set<string>): string {
  const now = new Date();
  const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const randPart = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
    const id = `mem_${dateStr}_${randPart}`;
    if (!existingIds || !existingIds.has(id)) {
      return id;
    }
  }
  for (let n = 0; n < 1000; n++) {
    const id = `mem_${dateStr}_${String(n).padStart(3, '0')}`;
    if (!existingIds || !existingIds.has(id)) {
      return id;
    }
  }
  throw new Error('当日记忆 ID 已用尽，请先清理旧记忆');
}

/** 加载全部条目（带缓存：读文件+解析一次，后续访问走内存） */
export async function loadAllEntries(): Promise<MemoryEntry[]> {
  if (_entriesCache) return _entriesCache;
  const content = await readMemoryFile();
  _entriesCache = content.trim() ? parseMemoryMd(content) : [];
  return _entriesCache;
}

/** 余弦相似度（向量长度不一致时返回 0） */
function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  const similarity = dot / (Math.sqrt(na) * Math.sqrt(nb));
  return Number.isFinite(similarity) ? similarity : 0;
}

/**
 * 语义相似度（/api/embed + memory_embeddings 缓存）。
 * 无缓存时按需生成；embedding 模型不可用时返回空 Map，由调用方回退关键词。
 */
async function semanticScores(
  entries: MemoryEntry[],
  query: string,
  api: OllamaAPI,
  model: string,
): Promise<Map<string, number>> {
  const bridge = window.metonaDesktop;
  if (!bridge?.db) return new Map();

  const embeddingEpoch = _embeddingEpoch;
  const queryResult = await api.embed(model, query);
  const queryVector = queryResult.embedding || queryResult.embeddings?.[0] || [];
  if (!queryVector.length) return new Map();

  let cached: Array<{ entry_id: string; vector: number[] }> = [];
  try {
    cached = await bridge.db.getMemoryEmbeddings(model);
  } catch {
    cached = [];
  }
  const vectors = new Map(cached.map((r) => [r.entry_id, r.vector]));

  const scores = new Map<string, number>();
  const missing: MemoryEntry[] = [];
  for (const entry of entries) {
    if (!vectors.has(entry.id) && missing.length < 50) missing.push(entry);
  }

  // 并发生成缺失向量（上限 4），避免 50 条串行 /api/embed 拖慢语义检索并触发工具超时。
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < missing.length) {
      const entry = missing[nextIndex++];
      try {
        const result = await api.embed(model, entry.content);
        const vector = result.embedding || result.embeddings?.[0] || [];
        if (!vector.length) continue;
        vectors.set(entry.id, vector);
        if (embeddingEpoch === _embeddingEpoch) {
          void bridge.db.saveMemoryEmbedding(entry.id, model, vector).catch(() => {});
        }
      } catch {
        /* 单条 embedding 失败不影响其他条目 */
      }
    }
  };
  const workerCount = Math.min(4, missing.length);
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  for (const entry of entries) {
    const vector = vectors.get(entry.id);
    if (vector?.length) {
      scores.set(entry.id, cosineSimilarity(queryVector, vector));
    }
  }
  return scores;
}

/**
 * 获取全局生效的 rule/preference/pinned 记忆（不依赖查询词）。
 * 用于图片-only 消息等没有文本查询、但仍需注入行为规则的场景。
 */
export async function getGlobalMemories(limit = 6): Promise<MemorySearchResult[]> {
  try {
    const entries = await loadAllEntries();
    const results = selectGlobalMemories(entries, limit);
    if (results.length > 0) {
      for (const result of results) recordMemoryAccess(result.id, entries);
      scheduleHitsFlush();
    }
    return results;
  } catch {
    return [];
  }
}

/** 搜索记忆（读取缓存 → 关键词/IDF + 语义混合 → 更新访问计数并调度延迟写回） */
export async function search(query: string, limit = 0): Promise<MemorySearchResult[]> {
  try {
    const trimmedQuery = String(query || '').trim();
    if (!trimmedQuery) return [];
    maybeRunTTLDecay().catch(() => {}); // 非阻塞，失败不影响搜索
    const entries = await loadAllEntries();
    let results = searchMemory(entries, trimmedQuery, 0, false);

    // ── 混合检索：关键词分数 + embedding 余弦相似度 ──
    const embeddingEnabled = state.get<boolean>('memoryEmbeddingEnabled', false);
    const embeddingModel = state.get<string>('memoryEmbeddingModel', '');
    const api = state.get<OllamaAPI | null>(KEYS.API, null);
    if (embeddingEnabled && embeddingModel && api) {
      try {
        const semantic = await semanticScores(entries, trimmedQuery, api, embeddingModel);
        if (semantic.size > 0) {
          const merged = new Map(results.map((r) => [r.id, r]));
          for (const entry of entries) {
            const similarity = semantic.get(entry.id) ?? 0;
            if (similarity < 0.2) continue;
            const boost = Math.round(similarity * 100);
            const existing = merged.get(entry.id);
            if (existing) existing.score += boost;
            else merged.set(entry.id, { ...entry, score: boost });
          }
          results = [...merged.values()].sort((a, b) => b.score - a.score);
        }
      } catch (err) {
        logDebug('语义记忆检索不可用，回退关键词', (err as Error).message);
      }
    }

    if (limit > 0) results = results.slice(0, limit);

    if (results.length > 0) {
      for (const result of results) recordMemoryAccess(result.id, entries);
      scheduleHitsFlush();
    }
    return results;
  } catch (err) {
    logWarn('记忆搜索失败', (err as Error).message);
    return [];
  }
}

/**
 * 按 Token 预算格式化检索结果（供 Prompt 注入）；不记录访问。
 */
export function formatMemoryContextWithBudget(
  memories: MemorySearchResult[],
  options: FormatMemoryContextOptions = {},
): string {
  return formatMemoryContext(memories, options);
}

/** 添加记忆条目（M8: 使用写入锁串行化） */
export async function addEntry(
  type: MemoryType,
  content: string,
  importance = 5,
  tags: string[] = [],
): Promise<MemoryEntry> {
  return withWriteLock(async () => {
    const trimmedContent = String(content || '').trim();
    if (!trimmedContent || trimmedContent.length < 2) {
      throw new Error('记忆内容不能为空且至少 2 个字符');
    }
    if (trimmedContent.length > MAX_MEMORY_CONTENT_CHARS) {
      throw new Error(`记忆内容过长（${trimmedContent.length} 字符），上限 ${MAX_MEMORY_CONTENT_CHARS}`);
    }
    if (!VALID_TYPES.includes(type)) {
      throw new Error(`无效的记忆类型: ${type}，必须为 fact / preference / rule`);
    }

    const securityCheck = scanMemorySecurity(trimmedContent);
    if (!securityCheck.safe) {
      throw new Error(`记忆内容被安全规则拦截: ${securityCheck.reason}`);
    }

    const finalTags = resolveEntryTags(tags, trimmedContent, 5);
    const tagSecurity = scanMemorySecurity(finalTags.join(' '));
    if (!tagSecurity.safe) {
      throw new Error(`记忆标签被安全规则拦截: ${tagSecurity.reason}`);
    }

    let entries = await loadAllEntries();

    // 容量检查：启用生命周期时先淘汰低价值条目；关闭时不做自动清理，仅提示手动处理。
    if (entries.length >= MAX_MEMORY_ENTRIES) {
      const ttlEnabled = state.get<boolean>('memoryTTLEnabled', true);
      if (ttlEnabled) {
        const cleaned = autoCleanEntries(entries);
        if (cleaned.evicted > 0) {
          entries = cleaned.entries;
          logMemory(
            '容量清理',
            `清理 ${cleaned.evicted} 条低价值记忆（上限 ${MAX_MEMORY_ENTRIES}），评分基于重要性+时间+访问`,
          );
        }
      }
      if (entries.length >= MAX_MEMORY_ENTRIES) {
        throw new Error(
          ttlEnabled
            ? `记忆容量已满（${MAX_MEMORY_ENTRIES} 条），且剩余条目均受保护，请先手动删除`
            : `记忆容量已满（${MAX_MEMORY_ENTRIES} 条），记忆生命周期已关闭，请手动删除或开启生命周期`,
        );
      }
    }

    // 去重检查（规范化后比较，不限类型：内容相同或高度相似视为重复）
    if (isDuplicateEntry(entries, trimmedContent)) {
      const existing = entries.find((e) => isDuplicateEntry([e], trimmedContent));
      const dup = existing || entries[entries.length - 1];
      logDebug('记忆去重: 已有相同条目', `${type}: ${trimmedContent.slice(0, 40)}`);
      throw new DuplicateEntryError(dup ? dup.id : '', dup ? dup.content.slice(0, 60) : trimmedContent.slice(0, 60));
    }

    const existingIds = new Set(entries.map((e) => e.id));
    const now = Date.now();
    const entry: MemoryEntry = {
      id: generateMemoryId(existingIds),
      type,
      content: trimmedContent,
      importance: Math.min(10, Math.max(1, Math.round(Number.isFinite(importance) ? importance : 5))),
      tags: finalTags,
      createdAt: now,
      updatedAt: now,
    };

    const updatedEntries = [...entries, entry];
    const fileContent = serializeMemoryMd(updatedEntries);
    const validation = validateMemoryMd(fileContent);
    if (!validation.valid) {
      throw new Error(`序列化后校验失败: ${validation.error}`);
    }

    await persistEntries(updatedEntries, '新增记忆', {});
    logMemory(`新增: ${type}`, trimmedContent.slice(0, 60));
    return entry;
  });
}

/** 替换记忆（子串匹配；要求 oldText 至少 5 个字符） */
export async function replaceEntry(
  oldText: string,
  newContent: string,
): Promise<{ success: boolean; message: string }> {
  return withWriteLock(async () => {
    if (!oldText || oldText.length < 5) {
      return { success: false, message: 'old_text 不能为空且至少 5 个字符（提高精确度）' };
    }
    const trimmedNew = String(newContent || '').trim();
    if (!trimmedNew || trimmedNew.length < 2) {
      return { success: false, message: 'new_content 不能为空且至少 2 个字符' };
    }
    if (trimmedNew.length > MAX_MEMORY_CONTENT_CHARS) {
      return { success: false, message: `new_content 过长，上限 ${MAX_MEMORY_CONTENT_CHARS} 字符` };
    }

    const securityCheck = scanMemorySecurity(trimmedNew);
    if (!securityCheck.safe) {
      return { success: false, message: `新内容被安全规则拦截: ${securityCheck.reason}` };
    }

    const entries = await loadAllEntries();
    const oldTextNorm = normalizeForDedup(oldText);
    if (!oldTextNorm) {
      return { success: false, message: 'old_text 不能为空或仅包含空白字符' };
    }
    const matches = entries.filter((e) => normalizeForDedup(e.content).includes(oldTextNorm));

    if (matches.length === 0) {
      return {
        success: false,
        message: `未找到包含 "${oldText.slice(0, 50)}" 的记忆。建议先调用 memory read_all 查看完整内容，再用精确的 old_text 重试`,
      };
    }
    if (matches.length > 1) {
      return { success: false, message: `匹配到 ${matches.length} 条记忆，请使用更精确的 old_text` };
    }

    const target = matches[0];
    if (isDuplicateEntry(entries, trimmedNew, target.id)) {
      return { success: false, message: '新内容与已有记忆重复，未执行替换' };
    }
    const now = Date.now();
    const baselineStep = getDecayBaselineStep(target, now);
    const contentChanged = trimmedNew !== target.content;
    const existingTags = sanitizeTags(Array.isArray(target.tags) ? target.tags : [], 5);
    const nextTags = isFallbackOnlyTags(existingTags) ? resolveEntryTags([], trimmedNew, 5) : existingTags;
    const tagSecurity = scanMemorySecurity(nextTags.join(' '));
    if (!tagSecurity.safe) {
      return { success: false, message: `记忆标签被安全规则拦截: ${tagSecurity.reason}` };
    }
    const updatedTarget: MemoryEntry = {
      ...target,
      content: trimmedNew,
      tags: nextTags,
      updatedAt: now,
      ...(baselineStep > 0 ? { decayStep: baselineStep } : { decayStep: undefined }),
    };
    const updatedEntries = entries.map((e) => (e.id === target.id ? updatedTarget : e));

    const fileContent = serializeMemoryMd(updatedEntries);
    const validation = validateMemoryMd(fileContent);
    if (!validation.valid) {
      return { success: false, message: `序列化后校验失败: ${validation.error}` };
    }

    await persistEntries(updatedEntries, '替换记忆', contentChanged ? { deleteIds: [target.id] } : {});
    logMemory('替换记忆', `${target.id}: ${oldText.slice(0, 30)} → ${trimmedNew.slice(0, 30)}`);
    return { success: true, message: `已替换记忆: ${target.id}` };
  });
}

/** 内部：对已加载条目中的目标应用 patch 并持久化。调用方必须持有写锁。 */
async function applyEntryPatch(
  entries: MemoryEntry[],
  target: MemoryEntry,
  patch: MemoryUpdatePatch,
  reason: string,
): Promise<MemoryUpdateResult> {
  if (!patch || typeof patch !== 'object') {
    return { success: false, message: '缺少更新字段' };
  }
  const updated: MemoryEntry = { ...target };
  let changed = false;
  let decayRelevantChange = false;
  let contentChanged = false;

  if (patch.type !== undefined) {
    if (!VALID_TYPES.includes(patch.type)) {
      return { success: false, message: `无效的记忆类型: ${patch.type}，必须为 fact / preference / rule` };
    }
    if (updated.type !== patch.type) {
      updated.type = patch.type;
      changed = true;
    }
  }

  if (patch.content !== undefined) {
    const trimmed = String(patch.content || '').trim();
    if (!trimmed || trimmed.length < 2) {
      return { success: false, message: 'content 不能为空且至少 2 个字符' };
    }
    if (trimmed.length > MAX_MEMORY_CONTENT_CHARS) {
      return { success: false, message: `content 过长，上限 ${MAX_MEMORY_CONTENT_CHARS} 字符` };
    }
    const securityCheck = scanMemorySecurity(trimmed);
    if (!securityCheck.safe) {
      return { success: false, message: `新内容被安全规则拦截: ${securityCheck.reason}` };
    }
    if (trimmed !== updated.content) {
      if (isDuplicateEntry(entries, trimmed, target.id)) {
        return { success: false, message: '新内容与已有记忆重复，未执行更新' };
      }
      updated.content = trimmed;
      contentChanged = true;
      decayRelevantChange = true;
      changed = true;
    }
  }

  if (patch.importance !== undefined) {
    const raw = Number(patch.importance);
    const next = Number.isFinite(raw) ? Math.min(10, Math.max(1, Math.round(raw))) : updated.importance;
    if (next !== updated.importance) {
      updated.importance = next;
      decayRelevantChange = true;
      changed = true;
    }
  }

  if (patch.tags !== undefined) {
    const nextTags = sanitizeTags(patch.tags, 5);
    const finalTags = nextTags.length > 0 ? nextTags : resolveEntryTags([], updated.content, 5);
    const tagSecurity = scanMemorySecurity(finalTags.join(' '));
    if (!tagSecurity.safe) {
      return { success: false, message: `记忆标签被安全规则拦截: ${tagSecurity.reason}` };
    }
    if (JSON.stringify(finalTags) !== JSON.stringify(updated.tags)) {
      updated.tags = finalTags;
      changed = true;
    }
  } else if (contentChanged && isFallbackOnlyTags(updated.tags)) {
    const refreshedTags = resolveEntryTags([], updated.content, 5);
    if (JSON.stringify(refreshedTags) !== JSON.stringify(updated.tags)) {
      updated.tags = refreshedTags;
    }
  }

  if (patch.pinned !== undefined) {
    const nextPinned = patch.pinned === true;
    if (nextPinned !== Boolean(updated.pinned)) {
      if (nextPinned) updated.pinned = true;
      else delete updated.pinned;
      changed = true;
    }
  }

  if (!changed) {
    return { success: true, message: '记忆未发生变化', entry: updated };
  }

  const now = Date.now();
  updated.updatedAt = now;
  if (decayRelevantChange) {
    // 编辑内容/重要性后把历史 30 天步数记为已应用，避免下次 TTL 立刻按建条日期扣减一遍。
    const baselineStep = getDecayBaselineStep(updated, now);
    if (baselineStep > 0) updated.decayStep = baselineStep;
    else delete updated.decayStep;
  }
  const updatedEntries = entries.map((entry) => (entry.id === target.id ? updated : entry));
  const validation = validateMemoryMd(serializeMemoryMd(updatedEntries));
  if (!validation.valid) {
    return { success: false, message: `序列化后校验失败: ${validation.error}` };
  }
  await persistEntries(updatedEntries, reason, contentChanged ? { deleteIds: [target.id] } : {});
  logMemory(reason, `${target.id}: 更新字段 ${Object.keys(patch).join(', ')}`);
  return { success: true, message: `已更新记忆: ${target.id}`, entry: updated };
}

/** 按 ID 精确更新记忆（UI 编辑 / 置顶使用）。 */
export async function updateEntryById(id: string, patch: MemoryUpdatePatch): Promise<MemoryUpdateResult> {
  return withWriteLock(async () => {
    const entries = await loadAllEntries();
    const target = entries.find((entry) => entry.id === id);
    if (!target) return { success: false, message: `记忆 ${id} 不存在` };
    return applyEntryPatch(entries, target, patch, '更新记忆');
  });
}

/** 按唯一子串更新记忆（memory 工具 update 使用）。 */
export async function updateEntry(oldText: string, patch: MemoryUpdatePatch): Promise<MemoryUpdateResult> {
  return withWriteLock(async () => {
    if (!oldText || oldText.length < 5) {
      return { success: false, message: 'old_text 不能为空且至少 5 个字符（提高精确度）' };
    }
    const oldTextNorm = normalizeForDedup(oldText);
    if (!oldTextNorm) {
      return { success: false, message: 'old_text 不能为空或仅包含空白字符' };
    }
    const entries = await loadAllEntries();
    const matches = entries.filter((entry) => normalizeForDedup(entry.content).includes(oldTextNorm));
    if (matches.length === 0) {
      return {
        success: false,
        message: `未找到包含 "${oldText.slice(0, 50)}" 的记忆。建议先调用 memory read_all 查看完整内容，再用精确的 old_text 重试`,
      };
    }
    if (matches.length > 1) {
      return { success: false, message: `匹配到 ${matches.length} 条记忆，请使用更精确的 old_text` };
    }
    return applyEntryPatch(entries, matches[0], patch, '更新记忆');
  });
}

/** 切换置顶状态（兼容旧调用与 UI 按钮）。 */
export async function setEntryPinned(id: string, pinned: boolean): Promise<MemoryUpdateResult> {
  return updateEntryById(id, { pinned });
}

/** 删除记忆（子串匹配；要求 oldText 至少 5 个字符） */
export async function removeEntry(oldText: string): Promise<{ success: boolean; message: string }> {
  return withWriteLock(async () => {
    if (!oldText || oldText.length < 5) {
      return { success: false, message: 'old_text 不能为空且至少 5 个字符（提高精确度）' };
    }
    const oldTextNorm = normalizeForDedup(oldText);
    if (!oldTextNorm) {
      return { success: false, message: 'old_text 不能为空或仅包含空白字符' };
    }

    const entries = await loadAllEntries();
    const matches = entries.filter((e) => normalizeForDedup(e.content).includes(oldTextNorm));

    if (matches.length === 0) {
      return {
        success: false,
        message: `未找到包含 "${oldText.slice(0, 50)}" 的记忆。建议先调用 memory read_all 查看完整内容，再用精确的 old_text 重试`,
      };
    }
    if (matches.length > 1) {
      return { success: false, message: `匹配到 ${matches.length} 条记忆，请使用更精确的 old_text` };
    }

    const newEntries = entries.filter((e) => e.id !== matches[0].id);
    await persistEntries(newEntries, '删除记忆', { deleteIds: [matches[0].id] });

    logMemory('删除记忆', `${matches[0].id}: ${oldText.slice(0, 50)}`);
    return { success: true, message: `已删除记忆: ${matches[0].id}` };
  });
}

/** 批量删除记忆（一次读+一次写，高效） */
export async function removeEntries(oldTexts: string[]): Promise<{
  success: boolean;
  message: string;
  results: Array<{ old_text: string; matched: boolean; entry_id?: string; error?: string }>;
  deleted: number;
  failed: number;
}> {
  return withWriteLock(async () => {
    const results: Array<{ old_text: string; matched: boolean; entry_id?: string; error?: string }> = [];
    let deleted = 0;
    let failed = 0;

    const validTexts = oldTexts.filter((t) => {
      const normalized = normalizeForDedup(t || '');
      if (!t || t.length < 5 || !normalized) {
        results.push({
          old_text: t || '(空)',
          matched: false,
          error: !t || t.length < 5 ? '至少 5 个字符' : '不能仅包含空白字符',
        });
        failed++;
        return false;
      }
      return true;
    });

    if (validTexts.length === 0) {
      return { success: false, message: '没有有效的 old_text（每个至少 5 个字符）', results, deleted, failed };
    }

    const entries = await loadAllEntries();
    const idsToDelete = new Set<string>();

    for (const oldText of validTexts) {
      const oldTextNorm = normalizeForDedup(oldText);
      const matches = entries.filter(
        (e) => !idsToDelete.has(e.id) && normalizeForDedup(e.content).includes(oldTextNorm),
      );

      if (matches.length === 0) {
        results.push({ old_text: oldText.slice(0, 50), matched: false, error: '未找到匹配' });
        failed++;
      } else if (matches.length > 1) {
        results.push({
          old_text: oldText.slice(0, 50),
          matched: false,
          error: `匹配到 ${matches.length} 条，需更精确`,
        });
        failed++;
      } else {
        idsToDelete.add(matches[0].id);
        results.push({ old_text: oldText.slice(0, 50), matched: true, entry_id: matches[0].id });
        deleted++;
      }
    }

    if (idsToDelete.size === 0) {
      return { success: false, message: `批量删除失败: ${failed} 条未匹配`, results, deleted: 0, failed };
    }

    const newEntries = entries.filter((e) => !idsToDelete.has(e.id));
    await persistEntries(newEntries, '批量删除记忆', { deleteIds: [...idsToDelete] });

    logMemory('批量删除', `删除 ${deleted} 条, 失败 ${failed} 条`);
    return {
      success: true,
      message: `批量删除完成: 成功 ${deleted} 条${failed > 0 ? `, 失败 ${failed} 条` : ''}`,
      results,
      deleted,
      failed,
    };
  });
}

/** 按 ID 精确删除记忆（UI 面板使用，避免子串误匹配） */
export async function removeEntryById(id: string): Promise<{ success: boolean; message: string }> {
  return withWriteLock(async () => {
    const entries = await loadAllEntries();
    const target = entries.find((e) => e.id === id);
    if (!target) {
      return { success: false, message: `记忆 ${id} 不存在` };
    }
    const newEntries = entries.filter((e) => e.id !== id);
    await persistEntries(newEntries, '删除记忆', { deleteIds: [id] });
    logMemory('删除记忆', `${id}: ${target.content.slice(0, 50)}`);
    return { success: true, message: `已删除记忆: ${id}` };
  });
}

/** 清空所有记忆（M8: 使用写入锁串行化） */
export async function clearAll(): Promise<void> {
  return withWriteLock(async () => {
    await persistEntries([], '清空全部记忆', { clearAll: true });
    _extractionSignatures.clear();
    logMemory('清空', '所有记忆已删除');
  });
}

// ═══════════════════════════════════════════════════════════════
// R57 / R106: TTL 衰减与访问追踪
// ═══════════════════════════════════════════════════════════════

let _lastTTLDecayTime = 0;
const TTL_DECAY_INTERVAL = 6 * 3600 * 1000;

/** 记录条目访问（search / getGlobalMemories 使用） */
export function recordMemoryAccess(entryId: string, entries: MemoryEntry[]): void {
  const entry = entries.find((e) => e.id === entryId);
  if (entry) {
    entry.lastAccessed = Date.now();
    entry.accessCount = (entry.accessCount || 0) + 1;
  }
}

/** 执行 TTL 衰减并持久化（写入锁内重新读缓存，避免与 CRUD 竞态） */
async function maybeRunTTLDecay(): Promise<void> {
  if (!state.get<boolean>('memoryTTLEnabled', true)) return;
  const now = Date.now();
  if (now - _lastTTLDecayTime < TTL_DECAY_INTERVAL) return;
  _lastTTLDecayTime = now;

  try {
    await withWriteLock(async () => {
      const entries = await loadAllEntries();
      if (entries.length === 0) return;

      const beforeIds = entries.map((entry) => entry.id);
      const { decayed, removed, changed } = applyTTLDecay(entries);
      if (changed) {
        const remainingIds = new Set(decayed.map((entry) => entry.id));
        const removedIds = beforeIds.filter((id) => !remainingIds.has(id));
        // 仅清理被移除条目的向量；单纯的 importance/decayStep 变化不影响正文 embedding。
        await persistEntries(decayed, 'TTL 衰减清理', { deleteIds: removedIds });
        logMemory('TTL 衰减', `已持久化: 移除 ${removed} 条，剩余 ${decayed.length} 条`);
      }
    });
  } catch (err) {
    logWarn('TTL 衰减执行失败', (err as Error).message);
  }
}

/**
 * 检查记忆系统是否可用（桌面环境且工作空间已设置）
 */
export function isMemoryAvailable(): boolean {
  const bridge = window.metonaDesktop;
  return !!(bridge?.isDesktop && bridge?.memoryAccess);
}

// ═══════════════════════════════════════════════════════════════
// 自动记忆提取
// ═══════════════════════════════════════════════════════════════

const _extractionSignatures = new Map<string, string>();

function fingerprintExtractionInput(messages: Array<{ role: string; content: string }>): string {
  const tail = messages
    .slice(-6)
    .map((m) => `${m.role}:${(m.content || '').slice(-300)}`)
    .join('|');
  let hash = 5381;
  for (let i = 0; i < tail.length; i++) {
    hash = ((hash << 5) + hash + tail.charCodeAt(i)) & 0x7fffffff;
  }
  return `${messages.length}:${hash.toString(36)}`;
}

/** 记录会话提取指纹；限制 Map 大小，避免长时间运行积累大量会话键。 */
function rememberExtractionSignature(sessionId: string, signature: string): void {
  if (_extractionSignatures.has(sessionId)) _extractionSignatures.delete(sessionId);
  _extractionSignatures.set(sessionId, signature);
  while (_extractionSignatures.size > 100) {
    const oldest = _extractionSignatures.keys().next().value;
    if (oldest === undefined) break;
    _extractionSignatures.delete(oldest);
  }
}

/** 取最近 15 轮构建提取文本，按对话轮次边界截取并限制总字符预算。 */
function buildExtractionConversation(messages: Array<{ role: string; content: string }>, maxChars = 4500): string {
  const allMsgs = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  const rounds: Array<{ user?: string; assistant?: string }> = [];
  for (let i = allMsgs.length - 1; i >= 0 && rounds.length < 15; i--) {
    const msg = allMsgs[i];
    if (msg.role === 'assistant') {
      const round: { user?: string; assistant?: string } = { assistant: msg.content };
      for (let j = i - 1; j >= 0; j--) {
        if (allMsgs[j].role === 'user') {
          round.user = allMsgs[j].content;
          i = j;
          break;
        }
      }
      rounds.unshift(round);
    } else if (msg.role === 'user' && (rounds.length === 0 || rounds[0].assistant === undefined)) {
      rounds.unshift({ user: msg.content });
    }
  }

  let conversationText = '';
  for (let i = rounds.length - 1; i >= 0; i--) {
    const round = rounds[i];
    const part = `[用户]: ${(round.user || '').slice(0, 800)}\n[AI]: ${(round.assistant || '').slice(0, 800)}`;
    const candidate = conversationText ? `${part}\n\n${conversationText}` : part;
    if (candidate.length > maxChars) {
      if (!conversationText) conversationText = candidate.slice(-maxChars);
      break;
    }
    conversationText = candidate;
  }
  return conversationText;
}

interface ExtractionEntry {
  type?: unknown;
  content?: unknown;
  importance?: unknown;
  tags?: unknown;
}

/** 从模型响应中提取 entries（支持纯 JSON、代码块与前后夹带文本）。 */
export function parseMemoryExtractionResponse(content: string): ExtractionEntry[] | null {
  if (!content || !content.trim()) return null;
  const tryParse = (raw: string): ExtractionEntry[] | null => {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)) {
        return (parsed as { entries: ExtractionEntry[] }).entries;
      }
    } catch {
      /* ignore */
    }
    return null;
  };

  const direct = tryParse(content.trim());
  if (direct) return direct;

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRegex.exec(content)) !== null) {
    const parsed = tryParse(fenceMatch[1].trim());
    if (parsed) return parsed;
  }

  for (let start = 0; start < content.length; start++) {
    if (content[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escapeNext = false;
    for (let i = start; i < content.length; i++) {
      const ch = content[i];
      if (escapeNext) {
        escapeNext = false;
        continue;
      }
      if (ch === '\\') {
        escapeNext = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const parsed = tryParse(content.slice(start, i + 1));
          if (parsed) return parsed;
          break;
        }
      }
    }
  }
  return null;
}

/**
 * 自动提取并保存记忆（对话结束时调用）。
 * 多层质量管控：轮次门槛 → LLM 提取 → 类型/长度/泛化/importance 过滤 → addEntry 去重。
 */
export async function extractAndSaveMemories(
  messages: Array<{ role: string; content: string }>,
  api: OllamaAPI,
  model: string,
  abortSignal?: AbortSignal,
  options: MemoryExtractionOptions = {},
): Promise<number> {
  if (abortSignal?.aborted) {
    logDebug('自动记忆提取已中止');
    return 0;
  }
  if (!state.get<boolean>('memoryAutoExtract', true)) {
    logDebug('自动记忆提取已关闭');
    return 0;
  }

  const userMsgs = messages.filter((m) => m.role === 'user');
  const assistantMsgs = messages.filter((m) => m.role === 'assistant');
  if (userMsgs.length < 3 || assistantMsgs.length < 2) {
    logDebug('自动记忆跳过: 对话轮次不足', `用户${userMsgs.length}条, AI${assistantMsgs.length}条`);
    return 0;
  }

  if (!isMemoryAvailable()) {
    logDebug('自动记忆跳过: 非桌面环境');
    return 0;
  }

  if (!api || typeof api.chat !== 'function') {
    logDebug('自动记忆跳过: API 不可用或 chat 方法不存在');
    return 0;
  }

  const conversationText = buildExtractionConversation(messages);
  const signature = fingerprintExtractionInput(messages);
  if (options.sessionId && !options.force) {
    if (_extractionSignatures.get(options.sessionId) === signature) {
      logDebug('自动记忆跳过: 本次会话对话未变化');
      return 0;
    }
  }

  const extractPrompt = buildMemoryExtractionPrompt(conversationText);

  try {
    const response = await api.chat({
      model,
      messages: [{ role: 'user', content: extractPrompt }],
      think: false,
      format: {
        type: 'object',
        properties: {
          entries: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', enum: ['fact', 'preference'] },
                content: { type: 'string' },
                importance: { type: 'integer' },
                tags: { type: 'array', items: { type: 'string' } },
              },
              required: ['type', 'content', 'importance', 'tags'],
            },
          },
        },
        required: ['entries'],
      },
      options: { num_ctx: 8192 },
      signal: abortSignal,
    });

    if (abortSignal?.aborted) {
      logDebug('自动记忆提取已中止');
      return 0;
    }

    const content = (response as { message?: { content?: string } })?.message?.content || '';
    const entries = parseMemoryExtractionResponse(content);
    if (!entries || entries.length === 0) {
      if (options.sessionId) rememberExtractionSignature(options.sessionId, signature);
      return 0;
    }
    if (options.sessionId) rememberExtractionSignature(options.sessionId, signature);

    let count = 0;
    const MAX_PER_EXTRACT = 2;

    for (const entry of entries) {
      if (count >= MAX_PER_EXTRACT) break;
      if (!entry || typeof entry !== 'object') continue;

      const type = String(entry.type || '').toLowerCase();
      if (!['fact', 'preference'].includes(type)) {
        logDebug('自动记忆过滤: 无效类型', String(entry.type));
        continue;
      }

      const entryContent = typeof entry.content === 'string' ? entry.content.trim() : '';
      if (entryContent.length < 8 || entryContent.length > 100) {
        logDebug('自动记忆过滤: 内容长度不符', `${entryContent.length}字符`);
        continue;
      }

      const GENERIC_KEYWORDS = ['喜欢', '正在', '需要', '想要', '希望', '使用', '做', '是', '有'];
      const startsWithGeneric = GENERIC_KEYWORDS.some((kw) => entryContent.startsWith(kw));
      if (startsWithGeneric && entryContent.length < 20) {
        logDebug('自动记忆过滤: 过于泛化', entryContent);
        continue;
      }

      const rawImportance = Number(entry.importance);
      const importance = Math.min(10, Math.max(1, Number.isFinite(rawImportance) ? Math.round(rawImportance) : 5));
      if (importance < 6) {
        logDebug('自动记忆过滤: importance 不足', `${importance}`);
        continue;
      }

      const rawTags = Array.isArray(entry.tags)
        ? entry.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 3)
        : [];

      try {
        await addEntry(type as MemoryType, entryContent, importance, rawTags);
        count++;
      } catch (err) {
        logDebug('自动记忆保存失败', (err as Error).message);
      }
    }

    if (count > 0) {
      logInfo('🧠 自动记忆提取完成', `从对话中提取了 ${count} 条有价值记忆`);
      try {
        const { showToast } = await import('../components/toast.js');
        showToast(`🧠 已自动保存 ${count} 条记忆`, 'success', 4000);
      } catch {
        /* toast 不可用不影响主流程 */
      }
    }
    return count;
  } catch (err) {
    logDebug('自动记忆提取异常', (err as Error).message);
    return 0;
  }
}

/**
 * 初始化 MEMORY.md 文件
 * - 文件不存在 → 创建符合格式的空模板
 * - 文件存在但格式不符合 → 备份为 .bak-<ts>，然后创建空模板
 * - 文件存在且格式正确 → 不做任何操作
 */
export interface InitMemoryOptions {
  /** 工作空间切换：清空全局 memory_embeddings 缓存，避免不同工作空间相同条目 ID 命中旧向量。 */
  resetEmbeddings?: boolean;
}

export async function initMemoryFile(options: InitMemoryOptions = {}): Promise<{
  action: string;
  existed: boolean;
  valid: boolean;
  backedUp?: string;
}> {
  const bridge = window.metonaDesktop;
  if (!bridge?.isDesktop || !bridge?.memoryAccess) {
    logWarn('记忆初始化跳过', '非桌面环境或 bridge 不可用');
    return { action: 'skipped', existed: false, valid: false };
  }

  try {
    // 工作空间切换会调用 initMemoryFile；先同步丢弃旧工作空间缓存，避免初始化期间读到旧条目并写回新工作空间。
    invalidateMemoryCache();
    let embeddingsCleared = false;
    if (options.resetEmbeddings) {
      await clearMemoryEmbeddingCache();
      embeddingsCleared = true;
    }
    const result = await bridge.memoryAccess.init();
    if (!result.success) {
      logWarn('MEMORY.md 初始化失败', result.error || '未知错误');
      return { action: 'failed', existed: false, valid: false };
    }

    invalidateMemoryCache();
    if (result.action === 'recreated' && !embeddingsCleared) {
      // 文件被重建为空模板，旧条目 ID 对应的向量不再可信。
      await clearMemoryEmbeddingCache();
    }
    switch (result.action) {
      case 'created':
        logInfo('🧠 MEMORY.md 已创建（文件不存在，自动初始化）');
        break;
      case 'recreated':
        logWarn('🧠 MEMORY.md 格式错误已修复', `原文件备份至: ${result.backedUp || 'MEMORY.md.bak'}`);
        break;
      case 'valid':
        logInfo('🧠 MEMORY.md 格式校验通过', result.existed ? '文件已存在' : '');
        break;
    }

    return {
      action: result.action,
      existed: result.existed,
      valid: result.valid,
      backedUp: result.backedUp,
    };
  } catch (err) {
    logWarn('MEMORY.md 初始化异常', (err as Error).message);
    return { action: 'failed', existed: false, valid: false };
  }
}
