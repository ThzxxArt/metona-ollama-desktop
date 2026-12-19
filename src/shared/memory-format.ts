/**
 * MEMORY.md 格式（0.19 Memory v2）— 主进程与渲染进程共用的单一权威实现。
 *
 * 兼容 0.18 的旧条目头；新条目可带可选元数据：
 *   created / updated / pinned / decay / hits / last
 * 解析对旧文件容错，校验（写盘前）严格拒绝重复 ID、畸形标题、越界字段与超量条目。
 */

export type MemoryType = 'fact' | 'preference' | 'rule';

export interface MemoryEntry {
  id: string;
  type: MemoryType;
  content: string;
  importance: number;
  tags: string[];
  /** 最后访问时间（毫秒时间戳；0.18 R106 访问追踪） */
  lastAccessed?: number;
  /** 访问次数 */
  accessCount?: number;
  /** 0.19：创建时间；旧条目可从 ID 日期推导 */
  createdAt?: number;
  /** 0.19：最后修改时间 */
  updatedAt?: number;
  /** 0.19：置顶条目不受自动清理 / TTL 衰减 / 删除 */
  pinned?: boolean;
  /** 0.19：已经应用的 30 天衰减步数，保证 TTL 衰减幂等 */
  decayStep?: number;
}

export interface MemorySearchResult extends MemoryEntry {
  score: number;
}

export interface MemoryFormatValidation {
  valid: boolean;
  error?: string;
  line?: number;
}

export const MEMORY_FILE_NAME = 'MEMORY.md';
export const MEMORY_HEADER_LINE = '# METONA MEMORY';
export const MAX_MEMORY_ENTRIES = 500;
export const MAX_MEMORY_CONTENT_CHARS = 4000;
export const MAX_MEMORY_TAGS = 8;
export const MAX_MEMORY_TAG_CHARS = 40;
export const MEMORY_ID_RE = /^mem_\d{8}_\d{3}$/;

export const MEMORY_FILE_HEADER = `# METONA MEMORY
> ⚠️ 此文件由 memory 工具自动管理，严禁手动编辑
> 元数据格式: ## [类型] | id: [ID] | importance: [1-10] | tags: [tag1, tag2, ...]
> 可选字段: created / updated / pinned / decay / hits / last
> 条目内容紧跟元数据行，直到下一个 ## 或文件末尾

`;

export const VALID_MEMORY_TYPES: readonly MemoryType[] = ['fact', 'preference', 'rule'];

const KNOWN_FIELDS = new Set(['id', 'importance', 'tags', 'created', 'updated', 'pinned', 'decay', 'hits', 'last']);

type HeaderParse = { ok: true; typeRaw: string; fields: Record<string, string> } | { ok: false; error: string };

function parseHeaderLine(line: string): HeaderParse | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('##')) return null;
  if (!trimmed.startsWith('## ')) {
    return { ok: false, error: '条目标题必须以 "## " 开头' };
  }
  const body = trimmed.slice(3).trim();
  if (!body) return { ok: false, error: '条目标题为空' };
  const parts = body.split('|').map((part) => part.trim());
  const typeRaw = parts[0];
  if (!typeRaw) return { ok: false, error: '缺少记忆类型' };
  const fields: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (!part) return { ok: false, error: '元数据段为空' };
    const colon = part.indexOf(':');
    if (colon <= 0) return { ok: false, error: `无效的元数据段 "${part}"` };
    const key = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (!key) return { ok: false, error: '元数据字段名为空' };
    if (Object.prototype.hasOwnProperty.call(fields, key)) {
      return { ok: false, error: `重复的元数据字段 "${key}"` };
    }
    fields[key] = value;
  }
  return { ok: true, typeRaw, fields };
}

function parseNonNegativeInt(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
}

function parseTags(raw: string | undefined): string[] {
  if (!raw) return [];
  const unique: string[] = [];
  for (const part of raw.split(',')) {
    const tag = part.trim();
    if (tag && !unique.includes(tag)) unique.push(tag);
  }
  return unique;
}

function clampImportance(value: number, fallback = 5): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(10, Math.max(1, Math.round(value)));
}

/** 统一处理 UTF-8 BOM 与 CRLF/CR 换行，避免 Windows 文件在解析/校验时被误判或写入 \r。 */
function normalizeMemoryDocument(content: string): string {
  return content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** 清洗单个标签：替换会破坏条目头格式的换行/竖线/逗号/控制字符，并限制长度。 */
export function sanitizeMemoryTag(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  return text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[|,]/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MEMORY_TAG_CHARS)
    .trim();
}

/** 清洗标签数组：去重、限制数量与长度；非数组或数量上限非法返回空数组。 */
export function sanitizeMemoryTags(rawTags: unknown, maxCount = MAX_MEMORY_TAGS): string[] {
  if (!Array.isArray(rawTags) || !Number.isFinite(maxCount) || maxCount <= 0) return [];
  const unique: string[] = [];
  for (const raw of rawTags) {
    const tag = sanitizeMemoryTag(raw);
    if (tag && !unique.includes(tag)) unique.push(tag);
    if (unique.length >= maxCount) break;
  }
  return unique;
}

function normalizeEntryForSerialize(entry: MemoryEntry): MemoryEntry {
  const rawTags = Array.isArray(entry.tags) ? entry.tags : [];
  const tags = sanitizeMemoryTags(rawTags, MAX_MEMORY_TAGS);
  return {
    ...entry,
    type: VALID_MEMORY_TYPES.includes(entry.type) ? entry.type : 'fact',
    content: normalizeMemoryDocument(String(entry.content || '')).trim(),
    importance: clampImportance(entry.importance),
    tags,
  };
}

/**
 * 解析 MEMORY.md 为条目数组（容错：旧格式、非法 importance 钳制、无效标题当内容）。
 * 严格写入校验请使用 validateMemoryMd。
 */
export function parseMemoryMd(content: string): MemoryEntry[] {
  const normalized = content ? normalizeMemoryDocument(content) : '';
  if (!normalized.trim()) return [];

  const entries: MemoryEntry[] = [];
  const lines = normalized.split('\n');
  let currentEntry: MemoryEntry | null = null;
  let contentLines: string[] = [];

  const flushCurrent = (): void => {
    if (!currentEntry) return;
    const text = contentLines.join('\n').trim();
    if (text) entries.push({ ...currentEntry, content: text });
    currentEntry = null;
    contentLines = [];
  };

  for (const line of lines) {
    if (line.trim().startsWith('##')) {
      const parsed = parseHeaderLine(line);
      if (parsed?.ok) {
        const type = parsed.typeRaw.toLowerCase();
        const fields = parsed.fields;
        const id = fields.id;
        const rawImportance = fields.importance;
        const importanceValue = rawImportance !== undefined ? Number(rawImportance) : Number.NaN;
        const looksLikeEntry =
          VALID_MEMORY_TYPES.includes(type as MemoryType) &&
          typeof id === 'string' &&
          MEMORY_ID_RE.test(id) &&
          rawImportance !== undefined &&
          /^\d+$/.test(rawImportance) &&
          fields.tags !== undefined;

        if (looksLikeEntry) {
          flushCurrent();
          const created = parseNonNegativeInt(fields.created);
          const updated = parseNonNegativeInt(fields.updated);
          const decay = parseNonNegativeInt(fields.decay);
          const hits = parseNonNegativeInt(fields.hits);
          const last = parseNonNegativeInt(fields.last);
          currentEntry = {
            id,
            type: type as MemoryType,
            content: '',
            importance: clampImportance(importanceValue),
            tags: parseTags(fields.tags),
            accessCount: hits ?? 0,
            ...(last !== undefined && { lastAccessed: last }),
            ...(created !== undefined && { createdAt: created }),
            ...(updated !== undefined && { updatedAt: updated }),
            ...(fields.pinned === 'true' && { pinned: true }),
            ...(decay !== undefined && decay > 0 && { decayStep: decay }),
          };
          continue;
        }
      }
    }
    if (currentEntry) contentLines.push(line);
  }
  flushCurrent();
  return entries;
}

/**
 * 严格校验 MEMORY.md。空文件/模板文件（只有头部注释）合法；
 * 条目必须字段完整、ID 唯一、importance 1-10、tags 非空、正文非空且不超过上限。
 */
export function validateMemoryMd(content: string): MemoryFormatValidation {
  const normalized = content ? normalizeMemoryDocument(content) : '';
  if (!normalized.trim()) {
    return { valid: false, error: '文件内容为空' };
  }
  const lines = normalized.split('\n');
  const firstLine = lines[0]?.trim();
  if (firstLine !== MEMORY_HEADER_LINE) {
    return {
      valid: false,
      error: `文件必须以 "# METONA MEMORY" 开头，当前: "${firstLine?.slice(0, 50) || '(空)'}"`,
      line: 1,
    };
  }

  const seenIds = new Set<string>();
  let entryCount = 0;
  let current: {
    id: string;
    headerLine: number;
    contentLines: string[];
    hasContent: boolean;
  } | null = null;

  const finalizeCurrent = (): MemoryFormatValidation | null => {
    if (!current) return null;
    const text = current.contentLines.join('\n').trim();
    if (!text) {
      return { valid: false, error: `第 ${current.headerLine} 行: 条目缺少内容`, line: current.headerLine };
    }
    if (text.length > MAX_MEMORY_CONTENT_CHARS) {
      return {
        valid: false,
        error: `第 ${current.headerLine} 行: 条目内容过长 (${text.length} 字符)，上限 ${MAX_MEMORY_CONTENT_CHARS}`,
        line: current.headerLine,
      };
    }
    current = null;
    return null;
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      if (current) current.contentLines.push(line);
      continue;
    }

    if (trimmed.startsWith('##')) {
      const parsed = parseHeaderLine(line);
      if (!parsed || !parsed.ok) {
        return {
          valid: false,
          error: `第 ${i + 1} 行: 无法解析条目标题${parsed && !parsed.ok ? `（${parsed.error}）` : ''}`,
          line: i + 1,
        };
      }
      const finalizeError = finalizeCurrent();
      if (finalizeError) return finalizeError;

      const fields = parsed.fields;
      for (const key of Object.keys(fields)) {
        if (!KNOWN_FIELDS.has(key)) {
          return { valid: false, error: `第 ${i + 1} 行: 未知的元数据字段 "${key}"`, line: i + 1 };
        }
      }

      const type = parsed.typeRaw.toLowerCase();
      if (!VALID_MEMORY_TYPES.includes(type as MemoryType)) {
        return {
          valid: false,
          error: `第 ${i + 1} 行: 无效的记忆类型 "${type}"，必须为 fact / preference / rule`,
          line: i + 1,
        };
      }

      const id = fields.id;
      if (!id || !MEMORY_ID_RE.test(id)) {
        return {
          valid: false,
          error: `第 ${i + 1} 行: 无效的 ID 格式 "${id ?? ''}"，必须为 mem_YYYYMMDD_NNN`,
          line: i + 1,
        };
      }
      if (seenIds.has(id)) {
        return { valid: false, error: `第 ${i + 1} 行: 重复的 ID "${id}"`, line: i + 1 };
      }
      seenIds.add(id);

      const rawImportance = fields.importance;
      if (rawImportance === undefined || !/^\d+$/.test(rawImportance)) {
        return {
          valid: false,
          error: `第 ${i + 1} 行: importance 必须为 1-10 的整数，当前: "${rawImportance ?? ''}"`,
          line: i + 1,
        };
      }
      const importance = Number(rawImportance);
      if (!Number.isInteger(importance) || importance < 1 || importance > 10) {
        return {
          valid: false,
          error: `第 ${i + 1} 行: importance 必须为 1-10 的整数，当前: "${rawImportance}"`,
          line: i + 1,
        };
      }

      const tagsRaw = fields.tags;
      if (tagsRaw === undefined) {
        return { valid: false, error: `第 ${i + 1} 行: tags 不能为空`, line: i + 1 };
      }
      const tags = parseTags(tagsRaw);
      if (tags.length === 0) {
        return { valid: false, error: `第 ${i + 1} 行: tags 至少需要一个标签`, line: i + 1 };
      }
      if (tags.length > MAX_MEMORY_TAGS) {
        return { valid: false, error: `第 ${i + 1} 行: tags 最多 ${MAX_MEMORY_TAGS} 个`, line: i + 1 };
      }
      const longTag = tags.find((tag) => tag.length > MAX_MEMORY_TAG_CHARS);
      if (longTag) {
        return {
          valid: false,
          error: `第 ${i + 1} 行: 标签过长 "${longTag.slice(0, 20)}..."，上限 ${MAX_MEMORY_TAG_CHARS} 字符`,
          line: i + 1,
        };
      }

      for (const key of ['created', 'updated', 'decay', 'hits', 'last'] as const) {
        const raw = fields[key];
        if (raw === undefined) continue;
        if (parseNonNegativeInt(raw) === undefined) {
          return {
            valid: false,
            error: `第 ${i + 1} 行: 字段 ${key} 必须是非负整数，当前: "${raw}"`,
            line: i + 1,
          };
        }
      }
      if (fields.pinned !== undefined && fields.pinned !== 'true' && fields.pinned !== 'false') {
        return {
          valid: false,
          error: `第 ${i + 1} 行: 字段 pinned 必须为 true 或 false，当前: "${fields.pinned}"`,
          line: i + 1,
        };
      }

      entryCount++;
      if (entryCount > MAX_MEMORY_ENTRIES) {
        return {
          valid: false,
          error: `记忆条目数超过上限 ${MAX_MEMORY_ENTRIES}`,
          line: i + 1,
        };
      }

      current = { id, headerLine: i + 1, contentLines: [], hasContent: false };
      continue;
    }

    if (!current) {
      // 头部注释区允许 > 说明行；其余条目外内容会导致读写不一致，必须拒绝。
      if (trimmed.startsWith('>')) continue;
      return {
        valid: false,
        error: `第 ${i + 1} 行: 条目外存在无法解析的内容`,
        line: i + 1,
      };
    }
    current.contentLines.push(line);
    if (trimmed) current.hasContent = true;
  }

  const finalizeError = finalizeCurrent();
  if (finalizeError) return finalizeError;
  return { valid: true };
}

/**
 * 序列化为 MEMORY.md 文本。旧条目（无 v2 元数据）输出保持 0.18 格式，便于回退与测试。
 */
export function serializeMemoryMd(entries: MemoryEntry[]): string {
  let content = MEMORY_FILE_HEADER;

  for (const rawEntry of entries) {
    if (!rawEntry.content || !rawEntry.content.trim()) continue;
    const entry = normalizeEntryForSerialize(rawEntry);
    const segments = [
      entry.type,
      `id: ${entry.id}`,
      `importance: ${entry.importance}`,
      `tags: ${entry.tags.join(', ') || 'untagged'}`,
    ];
    if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) && entry.createdAt >= 0) {
      segments.push(`created: ${Math.round(entry.createdAt)}`);
    }
    if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) && entry.updatedAt >= 0) {
      segments.push(`updated: ${Math.round(entry.updatedAt)}`);
    }
    if (entry.pinned === true) segments.push('pinned: true');
    if (typeof entry.decayStep === 'number' && Number.isFinite(entry.decayStep) && entry.decayStep > 0) {
      segments.push(`decay: ${Math.round(entry.decayStep)}`);
    }
    if (entry.accessCount && entry.accessCount > 0) {
      segments.push(`hits: ${Math.round(entry.accessCount)}`);
      if (entry.lastAccessed && entry.lastAccessed > 0) segments.push(`last: ${Math.round(entry.lastAccessed)}`);
    }
    content += `## ${segments.join(' | ')}\n`;
    content += `${entry.content}\n\n`;
  }

  return content;
}

/** 从 ID（mem_YYYYMMDD_NNN）提取本地日期时间戳；无法解析返回 fallback。 */
export function extractMemoryDateFromId(id: string, fallback = 0): number {
  const match = /^mem_(\d{4})(\d{2})(\d{2})_/.exec(id);
  if (!match) return fallback;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31) return fallback;
  const timestamp = new Date(year, month - 1, day).getTime();
  if (!Number.isFinite(timestamp)) return fallback;
  // 拒绝 2026-02-31 这类会被 Date 自动进位的非法日期。
  const parsed = new Date(timestamp);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
    return fallback;
  }
  return timestamp;
}

export function getEntryCreatedAt(entry: MemoryEntry, fallback = 0): number {
  if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) return entry.createdAt;
  return extractMemoryDateFromId(entry.id, fallback);
}

export function getEntryUpdatedAt(entry: MemoryEntry): number {
  if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) return entry.updatedAt;
  return getEntryCreatedAt(entry, 0);
}
