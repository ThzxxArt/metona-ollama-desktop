// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { state, KEYS } from '../src/renderer/state/state.js';
import {
  MAX_MEMORY_CONTENT_CHARS,
  MAX_MEMORY_TAGS,
  extractMemoryDateFromId,
  parseMemoryMd,
  serializeMemoryMd,
  validateMemoryMd,
  type MemoryEntry,
} from '../src/shared/memory-format.js';
import {
  applyTTLDecay,
  autoCleanEntries,
  getDecayBaselineStep,
  isDuplicateEntry,
  sanitizeTags,
} from '../src/renderer/services/memory/lifecycle.js';
import {
  formatMemoryContext,
  sanitizeMemoryForContext,
  searchMemory,
  tokenizeMemoryText,
} from '../src/renderer/services/memory/search.js';
import {
  addEntry,
  applyTTLDecay as applyTTLDecayFromService,
  clearAll,
  extractAndSaveMemories,
  initMemoryFile,
  invalidateMemoryCache,
  loadAllEntries,
  parseMemoryExtractionResponse,
  removeEntries,
  removeEntry,
  replaceEntry,
  search,
  setEntryPinned,
  updateEntry,
  updateEntryById,
} from '../src/renderer/services/memory-service.js';

const H = '# METONA MEMORY\n> managed\n\n';

function entry(overrides: Partial<MemoryEntry> & { content: string }): MemoryEntry {
  return {
    id: overrides.id || 'mem_20260101_001',
    type: overrides.type || 'fact',
    content: overrides.content,
    importance: overrides.importance ?? 5,
    tags: overrides.tags || ['tag'],
    ...overrides,
  };
}

function dateId(daysAgo: number, suffix = '001'): string {
  const d = new Date(Date.now() - daysAgo * 24 * 3600 * 1000);
  return `mem_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${suffix}`;
}

function makeEntry(
  id: string,
  type: MemoryEntry['type'],
  content: string,
  importance = 5,
  tags = ['tag'],
): MemoryEntry {
  return { id, type, content, importance, tags };
}

describe('memory-format 深度边界', () => {
  it('BOM 与 CRLF 文件可校验、解析、序列化且不残留回车', () => {
    const doc =
      '\uFEFF# METONA MEMORY\r\n> managed\r\n\r\n## fact | id: mem_20260101_001 | importance: 8 | tags: a\r\n第一行\r\n第二行\r\n';
    expect(validateMemoryMd(doc)).toEqual({ valid: true });
    const parsed = parseMemoryMd(doc);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].content).toBe('第一行\n第二行');
    const out = serializeMemoryMd(parsed);
    expect(out).not.toContain('\r');
    expect(validateMemoryMd(out)).toEqual({ valid: true });
    expect(parseMemoryMd(out)[0].content).toBe('第一行\n第二行');
  });

  it('条目外杂散内容被拒绝，条目内 > 行与空白计入正文', () => {
    expect(validateMemoryMd(H + '> note\n')).toEqual({ valid: true });
    expect(validateMemoryMd(H + 'stray line\n')).toMatchObject({ valid: false });
    expect(validateMemoryMd(H + '## fact | id: mem_20260101_001 | importance: 5 | tags: a\n> comment\n')).toEqual({
      valid: true,
    });

    const withQuote = H + '## fact | id: mem_20260101_002 | importance: 5 | tags: a\n正文\n> 引用行\n';
    const parsed = parseMemoryMd(withQuote);
    expect(parsed[0].content).toBe('正文\n> 引用行');

    const longWithQuote =
      H +
      `## fact | id: mem_20260101_003 | importance: 5 | tags: a\n${'x'.repeat(MAX_MEMORY_CONTENT_CHARS - 5)}\n> 123456\n`;
    expect(validateMemoryMd(longWithQuote)).toMatchObject({ valid: false });
  });

  it('序列化清洗危险标签与换行，限制标签数量且不输出非法元数据', () => {
    const unsafeTags = [
      'a|b',
      'c,d',
      'e\nf',
      '\u0000g',
      '  h  ',
      'h',
      ...Array.from({ length: 10 }, (_, i) => `t${i}`),
    ];
    const out = serializeMemoryMd([
      entry({
        id: 'mem_20260101_001',
        content: '正文\r\n第二行',
        importance: 9,
        tags: unsafeTags,
        createdAt: -1,
        updatedAt: Number.NaN,
        accessCount: 2,
        lastAccessed: -5,
      }),
    ]);
    expect(out).not.toContain('\r');
    const header = out.split('\n').find((line) => line.startsWith('## '))!;
    const segments = header
      .slice(3)
      .split('|')
      .map((segment) => segment.trim());
    expect(segments).toHaveLength(5);
    expect(segments[3]).toBe('tags: a b, c d, e f, g, h, t0, t1, t2');
    expect(header).not.toContain('created:');
    expect(header).not.toContain('updated:');
    expect(header).not.toContain('last:');
    expect(segments[4]).toBe('hits: 2');
    expect(validateMemoryMd(out)).toEqual({ valid: true });
    const parsed = parseMemoryMd(out)[0];
    expect(parsed.content).toBe('正文\n第二行');
    expect(parsed.tags).toHaveLength(MAX_MEMORY_TAGS);
  });

  it('非法日历日期从 ID 提取时安全回退', () => {
    expect(extractMemoryDateFromId('mem_20260231_001', 9)).toBe(9);
    expect(extractMemoryDateFromId('mem_20230229_001', 9)).toBe(9);
    expect(extractMemoryDateFromId('mem_19691231_001', 9)).toBe(9);
    expect(extractMemoryDateFromId('mem_20240229_001')).toBe(new Date(2024, 1, 29).getTime());
  });
});

describe('memory/lifecycle 深度边界', () => {
  it('空白内容不判重；标签清洗处理非数组、数量 0 与危险字符', () => {
    const entries = [entry({ content: '用户使用 Rust 开发后端' })];
    expect(isDuplicateEntry(entries, '   ')).toBe(false);
    expect(isDuplicateEntry([], '')).toBe(false);
    expect(sanitizeTags(['a|b', 'c,d', 'e\nf', '\u0000g', '   '], 5)).toEqual(['a b', 'c d', 'e f', 'g']);
    expect(sanitizeTags(['a'], 0)).toEqual([]);
    expect(sanitizeTags('bad' as never)).toEqual([]);
  });

  it('衰减基线按年龄计算并拒绝未来创建时间', () => {
    const now = Date.now();
    expect(getDecayBaselineStep(entry({ content: '旧', createdAt: now - 65 * 86400000 }), now)).toBe(2);
    expect(getDecayBaselineStep(entry({ content: '新', createdAt: now + 86400000 }), now)).toBe(0);
    expect(getDecayBaselineStep(entry({ content: '无日期', id: 'bad-id' }), now)).toBe(0);
  });

  it('访问保护的超龄 fact 不被衰减或移除', () => {
    const now = Date.now();
    const protectedOld = entry({
      id: dateId(150, '001'),
      content: '长期受访问保护的事实',
      importance: 2,
      accessCount: 5,
      lastAccessed: now,
    });
    const result = applyTTLDecay([protectedOld]);
    expect(result.changed).toBe(false);
    expect(result.removed).toBe(0);
    expect(result.decayed[0].importance).toBe(2);
  });

  it('容量不足时返回原条目且不丢受保护条目', () => {
    const entries = Array.from({ length: 6 }, (_, i) =>
      entry({
        id: `mem_20260101_${String(i).padStart(3, '0')}`,
        content: `条目 ${i}`,
        importance: 7,
        tags: ['x'],
      }),
    );
    expect(autoCleanEntries(entries, 10)).toEqual({ entries, evicted: 0 });
    const protectedOnly = [
      makeEntry('mem_20260101_001', 'rule', '规则'),
      entry({ id: 'mem_20260101_002', content: '置顶', pinned: true }),
    ];
    expect(autoCleanEntries(protectedOnly, 2)).toEqual({ entries: protectedOnly, evicted: 0 });
  });
});

describe('memory/search 深度边界', () => {
  const rules = Array.from({ length: 10 }, (_, i) =>
    makeEntry(`mem_20260101_${String(i + 1).padStart(3, '0')}`, 'rule', `规则 ${i}`, 9, ['规则']),
  );
  const fact = makeEntry('mem_20260102_001', 'fact', '用户使用 Rust 开发后端', 8, ['rust']);

  it('全局记忆很多时 limit 仍为查询命中保留名额', () => {
    const limited = searchMemory([...rules, fact], 'rust', 6, false);
    expect(limited).toHaveLength(6);
    expect(limited.some((r) => r.id === fact.id)).toBe(true);
    expect(limited.filter((r) => r.type === 'rule').length).toBeLessThanOrEqual(5);

    const one = searchMemory([...rules, fact], 'rust', 1, false);
    expect(one).toHaveLength(1);
    expect(one[0].id).toBe(fact.id);

    const manyFacts = Array.from({ length: 12 }, (_, i) =>
      makeEntry(`mem_20260102_${String(i + 2).padStart(3, '0')}`, 'fact', `用户使用 Rust 开发后端服务 ${i}`, 8, [
        'rust',
      ]),
    );
    const balanced = searchMemory([...rules, ...manyFacts], 'rust', 8, false);
    expect(balanced).toHaveLength(8);
    expect(balanced.filter((r) => r.type === 'fact').length).toBe(4);
    expect(balanced.filter((r) => r.type === 'rule').length).toBe(4);
  });

  it('无关查询用全局记忆填满 limit，命中结果按 ID 去重', () => {
    const noMatch = searchMemory(rules, '完全无关查询', 4, false);
    expect(noMatch).toHaveLength(4);
    expect(noMatch.every((r) => r.type === 'rule')).toBe(true);

    const dup1 = makeEntry('mem_20260103_001', 'fact', '用户使用 Rust 开发', 5, ['rust']);
    const dup2 = { ...dup1, content: '用户使用 Rust 开发后端' };
    const results = searchMemory([dup1, dup2], 'rust');
    expect(results.filter((r) => r.id === dup1.id)).toHaveLength(1);
  });

  it('内容清理处理开始/结束边界与 tokenize 边界', () => {
    expect(sanitizeMemoryForContext('a <<< tool_result_start x >>> b <<<TOOL_RESULT_END>>>')).toBe(
      'a [[TOOL_RESULT_START_ESCAPED]] b [[TOOL_RESULT_END_ESCAPED]]',
    );
    expect(sanitizeMemoryForContext('x\ny\tz')).toBe('x y z');
    expect(tokenizeMemoryText('')).toEqual([]);
    expect(tokenizeMemoryText('a 中')).toEqual(expect.arrayContaining(['中']));
    expect(formatMemoryContext([])).toBe('');
    const onlyUnknown = formatMemoryContext([{ ...entry({ content: '未知类型', type: 'custom' as never }), score: 1 }]);
    expect(onlyUnknown).toBe('');
  });
});

// ── memory-service 深度行为 ──

const hoisted = vi.hoisted(() => ({
  file: '',
  writes: [] as string[],
  cleared: 0,
  savedEmbeddings: [] as Array<{ entry_id: string; model: string; vector: number[] }>,
  clearGate: null as Promise<void> | null,
  api: {
    embed: vi.fn(async (_model: string, _input: string) => ({ embedding: [1, 0, 0] })),
    chat: vi.fn(async () => ({ message: { content: '{"entries":[]}' } })),
  },
}));

function bridge() {
  return {
    isDesktop: true,
    memoryAccess: {
      read: async () => ({ success: true, content: hoisted.file }),
      write: async (content: string) => {
        hoisted.file = content;
        hoisted.writes.push(content);
        return { success: true };
      },
      init: async () => ({ success: true, action: 'valid', existed: true, valid: true }),
    },
    db: {
      getMemoryEmbeddings: async () => [],
      saveMemoryEmbedding: async (entry_id: string, model: string, vector: number[]) => {
        hoisted.savedEmbeddings.push({ entry_id, model, vector });
        return { success: true };
      },
      clearMemoryEmbeddings: async () => {
        hoisted.cleared++;
        if (hoisted.clearGate) await hoisted.clearGate;
        return { success: true };
      },
    },
  };
}

beforeEach(() => {
  hoisted.file = '';
  hoisted.writes = [];
  hoisted.cleared = 0;
  hoisted.savedEmbeddings = [];
  hoisted.clearGate = null;
  vi.clearAllMocks();
  hoisted.api.embed.mockReset();
  hoisted.api.embed.mockResolvedValue({ embedding: [1, 0, 0] });
  hoisted.api.chat.mockReset();
  hoisted.api.chat.mockResolvedValue({ message: { content: '{"entries":[]}' } });
  (window as unknown as { metonaDesktop: unknown }).metonaDesktop = bridge();
  state.set(KEYS.API, hoisted.api);
  state.set('memoryEmbeddingEnabled', false);
  state.set('memoryEmbeddingModel', '');
  state.set('memoryAutoExtract', true);
  state.set('memoryTTLEnabled', true);
  invalidateMemoryCache();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('memory-service 深度边界', () => {
  it('空白查询直接返回空且不调用 embedding', async () => {
    state.set('memoryEmbeddingEnabled', true);
    state.set('memoryEmbeddingModel', 'nomic');
    hoisted.file = serializeMemoryMd([makeEntry(dateId(0, '001'), 'fact', '用户使用 Rust 开发后端', 8, ['rust'])]);
    invalidateMemoryCache();

    expect(await search('   \t\n ')).toEqual([]);
    expect(hoisted.api.embed).not.toHaveBeenCalled();
  });

  it('启用生命周期时旧事实衰减只生效一次，跨缓存重建保持幂等', async () => {
    const id = dateId(65, '001');
    hoisted.file = `${H}## fact | id: ${id} | importance: 6 | tags: old\n很旧的记忆\n`;
    invalidateMemoryCache();

    await search('很旧的记忆');
    await vi.waitFor(() => expect(hoisted.writes.length).toBeGreaterThan(0));
    expect(hoisted.file).toContain('importance: 4');
    expect(hoisted.file).toContain('decay: 2');

    hoisted.writes = [];
    invalidateMemoryCache();
    await search('很旧的记忆');
    await new Promise((r) => setTimeout(r, 20));
    expect(hoisted.writes).toHaveLength(0);
    const entries = await loadAllEntries();
    expect(entries[0]).toMatchObject({ importance: 4, decayStep: 2 });
  });

  it('关闭生命周期时不自动清理容量，满载拒绝新增且不丢条目', async () => {
    state.set('memoryTTLEnabled', false);
    const now = Date.now();
    const entries = Array.from({ length: 500 }, (_, i) =>
      entry({
        id: `mem_20260101_${String(i).padStart(3, '0')}`,
        content: `容量条目 ${i}`,
        importance: 5,
        tags: ['x'],
        createdAt: now,
      }),
    );
    hoisted.file = serializeMemoryMd(entries);
    invalidateMemoryCache();

    await expect(addEntry('fact', '无法加入的新记忆内容')).rejects.toThrow('记忆生命周期已关闭');
    const after = await loadAllEntries();
    expect(after).toHaveLength(500);
  });

  it('修改旧记忆重要性或替换内容不会立即重复扣减历史 TTL', async () => {
    const id = dateId(100, '001');
    hoisted.file = `${H}## fact | id: ${id} | importance: 8 | tags: t\n旧的高重要性事实\n`;
    invalidateMemoryCache();
    const updated = await updateEntryById(id, { importance: 5 });
    expect(updated.success).toBe(true);
    expect(updated.entry?.decayStep).toBe(3);
    const afterUpdate = (await loadAllEntries()).map((e) => ({ ...e }));
    const ttlAfterUpdate = applyTTLDecay(afterUpdate);
    expect(ttlAfterUpdate.changed).toBe(false);
    expect(ttlAfterUpdate.decayed[0].importance).toBe(5);

    hoisted.file = `${H}## fact | id: ${id} | importance: 5 | tags: t\n旧的普通事实\n`;
    invalidateMemoryCache();
    const replaced = await replaceEntry('旧的普通事实', '更新后的普通事实');
    expect(replaced.success).toBe(true);
    const afterReplace = await loadAllEntries();
    expect(afterReplace[0].decayStep).toBe(3);
    const ttlAfterReplace = applyTTLDecayFromService(afterReplace.map((e) => ({ ...e })));
    expect(ttlAfterReplace.changed).toBe(false);
    expect(ttlAfterReplace.decayed[0].importance).toBe(5);
  });

  it('仅包含空白的 old_text 不会误匹配并修改或删除记忆', async () => {
    await addEntry('fact', '用户喜欢喝咖啡哦', 5, ['咖啡']);
    const before = hoisted.file;

    await expect(replaceEntry('     ', '新的内容例子')).resolves.toMatchObject({ success: false });
    await expect(updateEntry('     ', { importance: 9 })).resolves.toMatchObject({ success: false });
    await expect(removeEntry('     ')).resolves.toMatchObject({ success: false });
    expect(hoisted.file).toBe(before);

    const batch = await removeEntries(['     ', '用户喜欢喝咖啡哦']);
    expect(batch.success).toBe(true);
    expect(batch.deleted).toBe(1);
    expect(batch.failed).toBe(1);
    expect(batch.results[0].matched).toBe(false);
    expect(batch.results[1].matched).toBe(true);
    expect(await loadAllEntries()).toEqual([]);
  });

  it('写入等待 embedding 缓存清理完成后才返回', async () => {
    let release!: () => void;
    hoisted.clearGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let resolved = false;
    const pending = addEntry('fact', '等待缓存清理完成的记忆').then((created) => {
      resolved = true;
      return created;
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(resolved).toBe(false);
    expect(hoisted.cleared).toBe(1);
    release();
    hoisted.clearGate = null;
    await pending;
    expect(resolved).toBe(true);
  });

  it('并发中的旧语义检索不会把旧向量写回已更新的缓存', async () => {
    state.set('memoryEmbeddingEnabled', true);
    state.set('memoryEmbeddingModel', 'nomic');
    const id = dateId(0, '001');
    hoisted.file = serializeMemoryMd([makeEntry(id, 'fact', '用户使用 Rust 开发后端', 8, ['rust'])]);
    invalidateMemoryCache();

    let resolveEntryEmbed!: (value: { embedding: number[] }) => void;
    const pendingEmbed = new Promise<{ embedding: number[] }>((resolve) => {
      resolveEntryEmbed = resolve;
    });
    hoisted.api.embed.mockImplementation(async (_model: string, input: string) => {
      if (input.includes('Rust')) return pendingEmbed;
      return { embedding: [1, 0, 0] };
    });

    const pendingSearch = search('rust');
    await new Promise((r) => setTimeout(r, 15));
    await addEntry('fact', '全新的记忆内容用于并发缓存测试', 5, ['新']);
    resolveEntryEmbed({ embedding: [1, 0, 0] });
    await pendingSearch;
    expect(hoisted.savedEmbeddings).toEqual([]);
  });

  it('initMemoryFile 在初始化完成前就丢弃旧工作空间缓存', async () => {
    hoisted.file = serializeMemoryMd([makeEntry(dateId(0, '001'), 'fact', '旧工作空间记忆', 5, ['old'])]);
    let reads = 0;
    let releaseInit!: (value: { success: boolean; action: string; existed: boolean; valid: boolean }) => void;
    const initPromise = new Promise<{
      success: boolean;
      action: string;
      existed: boolean;
      valid: boolean;
    }>((resolve) => {
      releaseInit = resolve;
    });
    const b = bridge();
    const originalRead = b.memoryAccess.read;
    b.memoryAccess.read = async () => {
      reads++;
      return originalRead();
    };
    b.memoryAccess.init = () => initPromise;
    (window as unknown as { metonaDesktop: unknown }).metonaDesktop = b;
    invalidateMemoryCache();
    await loadAllEntries();
    expect(reads).toBe(1);

    hoisted.file = '';
    const pendingInit = initMemoryFile();
    // 初始化尚未完成时缓存已失效，不会继续返回旧工作空间记忆。
    await loadAllEntries();
    expect(reads).toBe(2);
    releaseInit({ success: true, action: 'created', existed: false, valid: false });
    await expect(pendingInit).resolves.toMatchObject({ action: 'created' });
  });

  it('并发写入串行化，重复新增只成功一次且并发更新不互相覆盖', async () => {
    const contents = ['用户喜欢喝咖啡', '项目使用 Rust 开发', '偏好深色主题界面', '部署在 Linux 服务器'];
    const added = await Promise.all(contents.map((content, i) => addEntry('fact', content, 5, [`t${i}`])));
    expect(added).toHaveLength(4);
    expect(await loadAllEntries()).toHaveLength(4);

    const settled = await Promise.allSettled([
      addEntry('fact', '并发重复内容测试', 5, ['dup']),
      addEntry('fact', '并发重复内容测试', 5, ['dup']),
    ]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((r) => r.status === 'rejected')).toHaveLength(1);

    const all = await loadAllEntries();
    const target = all.find((e) => e.content === '用户喜欢喝咖啡')!;
    await Promise.all([
      updateEntryById(target.id, { importance: 9 }),
      updateEntryById(target.id, { tags: ['新标签'] }),
      setEntryPinned(target.id, true),
    ]);
    const finalEntry = (await loadAllEntries()).find((e) => e.id === target.id)!;
    expect(finalEntry).toMatchObject({ importance: 9, tags: ['新标签'], pinned: true });
  });
});

describe('自动提取 v2 深度边界', () => {
  const convo = [
    { role: 'user', content: '我用 Rust 开发后端' },
    { role: 'assistant', content: '好的' },
    { role: 'user', content: '项目叫 Metona' },
    { role: 'assistant', content: '了解' },
    { role: 'user', content: '我偏好深色主题界面' },
  ];

  it('响应中夹带 null/非对象条目不中断其余有效条目保存', async () => {
    hoisted.api.chat.mockResolvedValueOnce({
      message: {
        content: JSON.stringify({
          entries: [
            null,
            { type: 'fact', content: '用户使用 Rust 开发桌面应用', importance: 8, tags: ['rust'] },
            'bad-entry',
          ],
        }),
      },
    });
    expect(await extractAndSaveMemories(convo, hoisted.api as never, 'm')).toBe(1);
    expect(hoisted.file).toContain('用户使用 Rust 开发桌面应用');

    await clearAll();
    hoisted.api.chat.mockResolvedValueOnce({
      message: {
        content: JSON.stringify({
          entries: [{ type: 'fact', content: '用户偏好 TypeScript 桌面开发', importance: 8, tags: ['ts'] }, null],
        }),
      },
    });
    expect(await extractAndSaveMemories(convo, hoisted.api as never, 'm')).toBe(1);
  });

  it('设置关闭时服务层直接跳过自动提取，不调用模型', async () => {
    state.set('memoryAutoExtract', false);
    expect(await extractAndSaveMemories(convo, hoisted.api as never, 'm')).toBe(0);
    expect(hoisted.api.chat).not.toHaveBeenCalled();
    state.set('memoryAutoExtract', true);
  });

  it('模型响应后检测到中止不写入，也不记录去重指纹', async () => {
    const controller = new AbortController();
    hoisted.api.chat.mockImplementationOnce(async () => {
      controller.abort();
      return {
        message: {
          content: JSON.stringify({
            entries: [{ type: 'fact', content: '用户使用 Rust 开发桌面应用', importance: 9, tags: ['rust'] }],
          }),
        },
      };
    });
    expect(
      await extractAndSaveMemories(convo, hoisted.api as never, 'm', controller.signal, { sessionId: 'deep-abort' }),
    ).toBe(0);
    expect(hoisted.file).toBe('');

    hoisted.api.chat.mockResolvedValueOnce({ message: { content: '{"entries":[]}' } });
    expect(await extractAndSaveMemories(convo, hoisted.api as never, 'm', undefined, { sessionId: 'deep-abort' })).toBe(
      0,
    );
    expect(hoisted.api.chat).toHaveBeenCalledTimes(2);
  });

  it('clearAll 清理会话指纹，同一会话可重新提取', async () => {
    hoisted.api.chat.mockResolvedValue({
      message: {
        content: JSON.stringify({
          entries: [{ type: 'fact', content: '用户使用 Rust 开发桌面应用', importance: 8, tags: ['rust'] }],
        }),
      },
    });
    expect(await extractAndSaveMemories(convo, hoisted.api as never, 'm', undefined, { sessionId: 'deep-reset' })).toBe(
      1,
    );
    expect(await extractAndSaveMemories(convo, hoisted.api as never, 'm', undefined, { sessionId: 'deep-reset' })).toBe(
      0,
    );
    expect(hoisted.api.chat).toHaveBeenCalledTimes(1);

    await clearAll();
    expect(await extractAndSaveMemories(convo, hoisted.api as never, 'm', undefined, { sessionId: 'deep-reset' })).toBe(
      1,
    );
    expect(hoisted.api.chat).toHaveBeenCalledTimes(2);
  });

  it('解析响应支持多代码块与字符串内花括号/转义引号', () => {
    expect(
      parseMemoryExtractionResponse('```\nnot json\n```\n```json\n{"entries":[{"type":"fact","content":"a"}]}\n```'),
    ).toHaveLength(1);
    const nested = 'prefix {"note":"quote } and \\"","entries":[{"type":"fact","content":"x"}]} suffix';
    expect(parseMemoryExtractionResponse(nested)).toHaveLength(1);
    expect(parseMemoryExtractionResponse('```json\n{"entries": "not-array"}\n```')).toBeNull();
  });
});
