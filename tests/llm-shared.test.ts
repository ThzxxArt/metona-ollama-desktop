import { describe, it, expect } from 'vitest';
import {
  inferProviderCapabilities,
  normalizeMessages,
  parseToolArguments,
  providerHeaders,
  toAnthropicMessages,
  toAnthropicTools,
  toOpenAIMessages,
} from '../src/main/llm/shared.js';

describe('LLM 共享转换边界', () => {
  it('工具参数解析容错', () => {
    expect(parseToolArguments('not-json')).toEqual({});
    expect(parseToolArguments('[1,2]')).toEqual({});
    expect(parseToolArguments('{"a":1}')).toEqual({ a: 1 });
    expect(parseToolArguments({ b: 2 })).toEqual({ b: 2 });
  });

  it('消息归一化过滤非法字段', () => {
    const normalized = normalizeMessages([
      null,
      { role: 'invalid', content: 'x' },
      { role: 'user', content: 1, images: [1, 'img'], tool_calls: [null, { function: {} }], thinking: 1, tool_name: 2 },
    ]);
    expect(normalized).toEqual([
      {
        role: 'user',
        content: '',
        images: ['img'],
      },
    ]);
  });

  it('消息归一化保留真实工具调用 ID 与 tool_call_id', () => {
    const normalized = normalizeMessages([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'call_real_1', type: 'function', function: { name: 'read_file', arguments: '{}' } },
          { id: '', function: { name: 'read_file', arguments: '{}' } },
        ],
      },
      { role: 'tool', content: 'one', tool_name: 'read_file', tool_call_id: 'call_real_1' },
    ]);
    expect(normalized[0].tool_calls?.[0].id).toBe('call_real_1');
    expect(normalized[0].tool_calls?.[1].id).toBeUndefined();
    expect(normalized[1].tool_call_id).toBe('call_real_1');
  });

  it('OpenAI 转换覆盖无图片、无 tool_calls 与孤立 tool 消息', () => {
    const converted = toOpenAIMessages(
      normalizeMessages([
        { role: 'assistant', content: 'plain' },
        { role: 'user', content: 'hello' },
        { role: 'tool', content: 'orphan', tool_name: 'missing' },
      ]),
    );
    expect(converted[0]).toEqual({ role: 'assistant', content: 'plain' });
    expect(converted[1]).toEqual({ role: 'user', content: 'hello' });
    expect(converted[2].role).toBe('tool');
    expect(converted[2].tool_call_id).toMatch(/^call_/);
  });

  it('Anthropic 转换覆盖空 system、空用户消息、连续同角色与孤立 tool', () => {
    const converted = toAnthropicMessages(
      normalizeMessages([
        { role: 'system', content: '' },
        { role: 'user', content: '' },
        { role: 'user', content: 'one' },
        { role: 'user', content: 'two' },
        { role: 'assistant', content: 'answer' },
        { role: 'tool', content: 'orphan', tool_name: 'missing' },
      ]),
    );
    expect(converted.system).toBe('');
    expect(converted.messages[0].role).toBe('user');
    expect(converted.messages[0].content).toEqual([
      { type: 'text', text: 'one' },
      { type: 'text', text: 'two' },
    ]);
    expect(converted.messages[1]).toMatchObject({ role: 'assistant' });
    expect(converted.messages[2].content[0]).toMatchObject({ type: 'tool_result' });
  });

  it('Anthropic 工具转换过滤非法定义', () => {
    expect(toAnthropicTools([])).toBeUndefined();
    expect(
      toAnthropicTools([null, {}, { function: {} }, { function: { name: 'ok', description: 1, parameters: null } }]),
    ).toEqual([{ name: 'ok', description: '', input_schema: { type: 'object', properties: {} } }]);
  });

  it('认证头默认 x-api-key，并支持 bearer / both', () => {
    expect(providerHeaders('openai', null)).toEqual({ 'Content-Type': 'application/json' });
    expect(providerHeaders('openai', 'key')).toMatchObject({ Authorization: 'Bearer key' });

    expect(providerHeaders('anthropic', 'key')).toEqual({
      'Content-Type': 'application/json',
      'x-api-key': 'key',
      'anthropic-version': '2023-06-01',
    });
    expect(providerHeaders('anthropic', 'key', 'x-api-key')).toEqual({
      'Content-Type': 'application/json',
      'x-api-key': 'key',
      'anthropic-version': '2023-06-01',
    });
    expect(providerHeaders('anthropic', 'key', 'bearer')).toEqual({
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      Authorization: 'Bearer key',
    });
    expect(providerHeaders('anthropic', 'key', 'both')).toEqual({
      'Content-Type': 'application/json',
      'x-api-key': 'key',
      'anthropic-version': '2023-06-01',
      Authorization: 'Bearer key',
    });
    expect(providerHeaders('anthropic', '')).toEqual({ 'Content-Type': 'application/json' });
    expect(inferProviderCapabilities('claude-4-sonnet')).toEqual(['completion', 'tools', 'vision', 'thinking']);
    expect(inferProviderCapabilities('unknown-model')).toEqual(['completion', 'tools', 'vision', 'thinking']);
  });
});

describe('工具调用 ID 配对', () => {
  it('OpenAI 同名并行调用按真实 ID 配对乱序结果', () => {
    const converted = toOpenAIMessages(
      normalizeMessages([
        { role: 'user', content: '读两个文件' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'call_a', function: { name: 'read_file', arguments: { path: 'a.txt' } } },
            { id: 'call_b', function: { name: 'read_file', arguments: { path: 'b.txt' } } },
          ],
        },
        { role: 'tool', content: 'B', tool_name: 'read_file', tool_call_id: 'call_b' },
        { role: 'tool', content: 'A', tool_name: 'read_file', tool_call_id: 'call_a' },
      ]),
    );
    expect(converted[1].tool_calls?.map((call) => call.id)).toEqual(['call_a', 'call_b']);
    expect(converted[2]).toMatchObject({ role: 'tool', tool_call_id: 'call_b', content: 'B' });
    expect(converted[3]).toMatchObject({ role: 'tool', tool_call_id: 'call_a', content: 'A' });
  });

  it('OpenAI 旧数据无 ID 时仍按名称与顺序补齐', () => {
    const converted = toOpenAIMessages(
      normalizeMessages([
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { function: { name: 'read_file', arguments: { path: 'a.txt' } } },
            { function: { name: 'read_file', arguments: { path: 'b.txt' } } },
          ],
        },
        { role: 'tool', content: 'A', tool_name: 'read_file' },
        { role: 'tool', content: 'B', tool_name: 'read_file' },
      ]),
    );
    const ids = converted[0].tool_calls?.map((call) => call.id);
    expect(ids?.[0]).toMatch(/^call_/);
    expect(ids?.[1]).toMatch(/^call_/);
    expect(converted[1].tool_call_id).toBe(ids?.[0]);
    expect(converted[2].tool_call_id).toBe(ids?.[1]);
  });

  it('Anthropic tool_use/tool_result 保留真实 ID 并乱序配对', () => {
    const converted = toAnthropicMessages(
      normalizeMessages([
        { role: 'user', content: '读两个文件' },
        {
          role: 'assistant',
          content: '开始',
          tool_calls: [
            { id: 'toolu_a', function: { name: 'read_file', arguments: { path: 'a.txt' } } },
            { id: 'toolu_b', function: { name: 'read_file', arguments: { path: 'b.txt' } } },
          ],
        },
        { role: 'tool', content: 'B', tool_name: 'read_file', tool_call_id: 'toolu_b' },
        { role: 'tool', content: 'A', tool_name: 'read_file' },
      ]),
    );
    const assistant = converted.messages[1];
    expect(assistant.content).toEqual([
      { type: 'text', text: '开始' },
      { type: 'tool_use', id: 'toolu_a', name: 'read_file', input: { path: 'a.txt' } },
      { type: 'tool_use', id: 'toolu_b', name: 'read_file', input: { path: 'b.txt' } },
    ]);

    const results = converted.messages[2];
    expect(results.content).toEqual([
      { type: 'tool_result', tool_use_id: 'toolu_b', content: 'B' },
      { type: 'tool_result', tool_use_id: 'toolu_a', content: 'A' },
    ]);
  });

  it('Anthropic 旧数据无 ID 时生成 ID 并按名称顺序配对', () => {
    const converted = toAnthropicMessages(
      normalizeMessages([
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { function: { name: 'read_file', arguments: {} } },
            { function: { name: 'read_file', arguments: {} } },
          ],
        },
        { role: 'tool', content: 'one', tool_name: 'read_file' },
        { role: 'tool', content: 'two', tool_name: 'read_file' },
      ]),
    );
    const uses = converted.messages[0].content.filter((block) => block.type === 'tool_use');
    expect(uses).toHaveLength(2);
    const results = converted.messages[1].content.filter((block) => block.type === 'tool_result');
    expect(results).toEqual([
      { type: 'tool_result', tool_use_id: (uses[0] as { id: string }).id, content: 'one' },
      { type: 'tool_result', tool_use_id: (uses[1] as { id: string }).id, content: 'two' },
    ]);
  });
});
