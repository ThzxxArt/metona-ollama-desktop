/**
 * 记忆生命周期：去重、容量清理、幂等 TTL 衰减与统计（纯函数）。
 */

import {
  getEntryCreatedAt,
  MAX_MEMORY_ENTRIES,
  sanitizeMemoryTags,
  type MemoryEntry,
  type MemoryType,
} from '../../../shared/memory-format.js';
import { estimateTokens } from '../context/tokenizer.js';

/** 词级 Jaccard / 中文 bigram 相似度（0.18 M5 行为保持）。 */
export function simpleSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const hasChinese = /[\u4e00-\u9fff]/.test(a) || /[\u4e00-\u9fff]/.test(b);

  if (hasChinese) {
    const getBigrams = (s: string): Set<string> => {
      const bigrams = new Set<string>();
      for (let i = 0; i < s.length - 1; i++) {
        bigrams.add(s.slice(i, i + 2));
      }
      return bigrams;
    };
    const aBigrams = getBigrams(a.toLowerCase());
    const bBigrams = getBigrams(b.toLowerCase());
    let intersection = 0;
    for (const bg of aBigrams) {
      if (bBigrams.has(bg)) intersection++;
    }
    const union = aBigrams.size + bBigrams.size - intersection;
    return union === 0 ? 0 : intersection / union;
  }

  const aWords = new Set(a.toLowerCase().split(/\s+/));
  const bWords = new Set(b.toLowerCase().split(/\s+/));
  let intersection = 0;
  for (const w of aWords) {
    if (bWords.has(w)) intersection++;
  }
  const union = aWords.size + bWords.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** 规范化文本用于去重比较：全角→半角标点、统一空白、转小写。 */
export function normalizeForDedup(text: string): string {
  const FULLWIDTH_MAP: Record<string, string> = {
    '\uff0c': ',',
    '\uff1a': ':',
    '\uff1b': ';',
    '\uff08': '(',
    '\uff09': ')',
    '\u300a': '<',
    '\u300b': '>',
    '\u201c': '"',
    '\u201d': '"',
    '\u2018': "'",
    '\u2019': "'",
    '\uff01': '!',
    '\uff0f': '/',
    '\u3001': ',',
  };
  let result = '';
  for (const ch of text) {
    result += FULLWIDTH_MAP[ch] || ch;
  }
  return result.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 判断内容是否与已有条目重复（可排除指定 ID，用于更新）。 */
export function isDuplicateEntry(entries: MemoryEntry[], content: string, excludeId?: string): boolean {
  const normalizedNew = normalizeForDedup(content);
  if (!normalizedNew) return false;
  for (const entry of entries) {
    if (excludeId && entry.id === excludeId) continue;
    const normalizedExisting = normalizeForDedup(entry.content);
    const prefixLen = Math.min(30, normalizedNew.length, normalizedExisting.length);
    if (prefixLen > 10 && normalizedNew.slice(0, prefixLen) === normalizedExisting.slice(0, prefixLen)) {
      return true;
    }
    if (normalizedNew.length < 40 && normalizedExisting.includes(normalizedNew)) return true;
    if (normalizedExisting.length < 40 && normalizedNew.includes(normalizedExisting)) return true;
    if (simpleSimilarity(normalizedExisting, normalizedNew) > 0.65) return true;
  }
  return false;
}

/** 清洗标签：替换格式分隔符/控制字符、trim、去重、限制数量与长度；空则返回 []。 */
export function sanitizeTags(tags: string[], maxCount = 5): string[] {
  return sanitizeMemoryTags(tags, maxCount);
}

/** 自动提取标签（0.19：中文按词/短片段提取，最多 5 个）。 */
export function extractTags(text: string): string[] {
  const words = text
    .replace(/[^\w\u4e00-\u9fff\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1);
  return sanitizeTags([...new Set(words)], 5);
}

export interface CleanupResult {
  entries: MemoryEntry[];
  evicted: number;
}

/**
 * 容量清理：rule 与 pinned 永不淘汰；综合重要性、年龄与访问频率评分。
 * 只淘汰可清理条目；若可清理数量不足则返回原数组（调用方决定是否拒绝新增）。
 */
export function autoCleanEntries(entries: MemoryEntry[], maxEntries = MAX_MEMORY_ENTRIES): CleanupResult {
  if (entries.length < maxEntries) return { entries, evicted: 0 };

  const now = Date.now();
  const THIRTY_DAYS = 30 * 24 * 3600 * 1000;
  const SEVEN_DAYS = 7 * 24 * 3600 * 1000;

  const scored = entries
    .filter((entry) => entry.type !== 'rule' && !entry.pinned)
    .map((entry) => {
      const createdAt = getEntryCreatedAt(entry, now);
      const ageMs = Math.max(0, now - createdAt);
      let score = entry.importance * 2;
      if (ageMs > THIRTY_DAYS && entry.importance < 7) score -= 3;
      if (ageMs < SEVEN_DAYS) score += 2;
      // 访问频率与最近访问保护：经常被检索的记忆优先保留。
      score += Math.min(entry.accessCount || 0, 5);
      if (entry.lastAccessed && now - entry.lastAccessed < THIRTY_DAYS) score += 2;
      return { entry, score };
    })
    .sort((a, b) => a.score - b.score || getEntryCreatedAt(a.entry, 0) - getEntryCreatedAt(b.entry, 0));

  const targetEvict = Math.max(1, Math.floor(entries.length * 0.2));
  const evictCount = Math.min(targetEvict, scored.length);
  if (evictCount === 0) return { entries, evicted: 0 };

  const evictIds = new Set(scored.slice(0, evictCount).map((s) => s.entry.id));
  return {
    entries: entries.filter((entry) => !evictIds.has(entry.id)),
    evicted: evictIds.size,
  };
}

/** 计算某条目在当前年龄下已经走过的 30 天衰减步数（用于编辑后重置衰减基线）。 */
export function getDecayBaselineStep(entry: MemoryEntry, now = Date.now()): number {
  const createdAt = getEntryCreatedAt(entry, now);
  const ageDays = Math.max(0, (now - createdAt) / (24 * 3600 * 1000));
  return Math.floor(ageDays / 30);
}

/**
 * TTL 衰减（0.19 幂等版）：
 * - rule / pinned 完全不衰减；
 * - preference 90 天且 importance <= 3 且未受访问保护时移除；
 * - fact 使用 decayStep 记录已应用步数，重复调用不会重复扣减；
 * - 访问频率作为保留因素。
 */
export function applyTTLDecay(entries: MemoryEntry[]): { decayed: MemoryEntry[]; removed: number; changed: boolean } {
  const now = Date.now();
  const ONE_DAY = 24 * 3600 * 1000;
  const removed: string[] = [];
  let changed = false;

  const decayed = entries.filter((entry) => {
    if (entry.type === 'rule' || entry.pinned) return true;

    const createdAt = getEntryCreatedAt(entry, now);
    const ageDays = Math.max(0, (now - createdAt) / ONE_DAY);
    const lastAccessed = entry.lastAccessed || createdAt;
    const accessCount = entry.accessCount || 0;
    const daysSinceAccess = (now - lastAccessed) / ONE_DAY;
    const accessProtected = daysSinceAccess < 30 || accessCount >= 3;

    if (entry.type === 'preference') {
      if (ageDays > 90 && entry.importance <= 3 && !accessProtected) {
        removed.push(entry.id);
        changed = true;
        return false;
      }
      return true;
    }

    if (entry.type === 'fact') {
      if (accessProtected && ageDays < 120) return true;
      if (ageDays > 60 && entry.importance <= 2 && !accessProtected) {
        removed.push(entry.id);
        changed = true;
        return false;
      }
      if (ageDays > 90 && entry.importance <= 4 && !accessProtected) {
        removed.push(entry.id);
        changed = true;
        return false;
      }
      if (entry.importance >= 8) return true;

      if (!accessProtected && ageDays >= 30) {
        const allowedSteps = Math.floor(ageDays / 30);
        const appliedSteps = entry.decayStep ?? 0;
        if (allowedSteps > appliedSteps) {
          const stepsToApply = allowedSteps - appliedSteps;
          const nextImportance = Math.max(1, entry.importance - stepsToApply);
          entry.decayStep = allowedSteps;
          changed = true;
          if (nextImportance < entry.importance) {
            entry.importance = nextImportance;
          }
        }
      }
      return true;
    }

    return true;
  });

  return { decayed, removed: removed.length, changed };
}

export interface MemoryStats {
  total: number;
  byType: Record<MemoryType, number>;
  pinned: number;
  accessed: number;
  averageImportance: number;
  estimatedTokens: number;
  topTags: Array<{ tag: string; count: number }>;
}

export function getMemoryStats(entries: MemoryEntry[]): MemoryStats {
  const byType: Record<MemoryType, number> = { fact: 0, preference: 0, rule: 0 };
  const tagCounts = new Map<string, number>();
  let importanceSum = 0;
  let pinned = 0;
  let accessed = 0;
  let contentLength = 0;

  for (const entry of entries) {
    if (byType[entry.type] !== undefined) byType[entry.type]++;
    importanceSum += entry.importance;
    if (entry.pinned) pinned++;
    if ((entry.accessCount || 0) > 0) accessed++;
    const tags = Array.isArray(entry.tags) ? entry.tags : [];
    contentLength += (entry.content || '').length + tags.length * 8 + 32;
    for (const tag of tags) {
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    }
  }

  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([tag, count]) => ({ tag, count }));

  return {
    total: entries.length,
    byType,
    pinned,
    accessed,
    averageImportance: entries.length > 0 ? importanceSum / entries.length : 0,
    estimatedTokens: estimateTokens('x'.repeat(Math.min(contentLength, 20_000))),
    topTags,
  };
}
