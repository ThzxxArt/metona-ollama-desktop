import { describe, it, expect } from 'vitest';
import {
  ANTHROPIC_STRUCTURED_TOOL_DESCRIPTION,
  ANTHROPIC_STRUCTURED_TOOL_NAME,
  buildAnthropicStructuredOutput,
  downgradeOpenAIResponseFormat,
  normalizeAnthropicInputSchema,
  openAIResponseFormatMode,
  stringifyStructuredToolInput,
  toOpenAIResponseFormat,
} from '../src/main/llm/structured-output.js';

const schema = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    score: { type: 'number' },
  },
  required: ['answer'],
};

describe('OpenAI response_format 转换', () => {
  it('缺失或非法 format 不发送 response_format', () => {
    expect(toOpenAIResponseFormat(undefined)).toBeUndefined();
    expect(toOpenAIResponseFormat(null)).toBeUndefined();
    expect(toOpenAIResponseFormat(false)).toBeUndefined();
    expect(toOpenAIResponseFormat(42)).toBeUndefined();
    expect(toOpenAIResponseFormat([])).toBeUndefined();
  });

  it('json_object 与 json 字符串原样映射', () => {
    expect(toOpenAIResponseFormat({ type: 'json_object' })).toEqual({ type: 'json_object' });
    expect(toOpenAIResponseFormat('json')).toEqual({ type: 'json_object' });
  });

  it('JSON Schema 包装为 json_schema 且 strict=false', () => {
    expect(toOpenAIResponseFormat(schema)).toEqual({
      type: 'json_schema',
      json_schema: { name: 'metona_schema', schema, strict: false },
    });
  });

  it('已是 json_schema 包装时保留名称、schema 与 strict', () => {
    expect(
      toOpenAIResponseFormat({
        type: 'json_schema',
        json_schema: { name: 'custom', schema, strict: true },
      }),
    ).toEqual({
      type: 'json_schema',
      json_schema: { name: 'custom', schema, strict: true },
    });

    expect(toOpenAIResponseFormat({ type: 'json_schema', json_schema: { schema: 'bad' } })).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'metona_schema', strict: false },
    });
  });

  it('降级顺序为 json_schema → json_object → 不传', () => {
    const wrapped = toOpenAIResponseFormat(schema);
    expect(openAIResponseFormatMode(wrapped)).toBe('json_schema');
    const object = downgradeOpenAIResponseFormat(wrapped);
    expect(object).toEqual({ type: 'json_object' });
    expect(openAIResponseFormatMode(object)).toBe('json_object');
    const none = downgradeOpenAIResponseFormat(object);
    expect(none).toBeUndefined();
    expect(openAIResponseFormatMode(none)).toBe('none');
    expect(downgradeOpenAIResponseFormat(undefined)).toBeUndefined();
  });
});

describe('Anthropic 结构化输出计划', () => {
  it('无 format 时不启用', () => {
    expect(buildAnthropicStructuredOutput(undefined, false)).toEqual({
      enabled: false,
      forced: false,
      promptSuffix: '',
    });
  });

  it('无业务 tools 时使用强制内部工具', () => {
    const plan = buildAnthropicStructuredOutput(schema, false);
    expect(plan).toMatchObject({
      enabled: true,
      forced: true,
      tool: {
        name: ANTHROPIC_STRUCTURED_TOOL_NAME,
        description: ANTHROPIC_STRUCTURED_TOOL_DESCRIPTION,
        input_schema: schema,
      },
      toolChoice: { type: 'tool', name: ANTHROPIC_STRUCTURED_TOOL_NAME },
      promptSuffix: '',
    });
  });

  it('有业务 tools 时只追加提示词约束', () => {
    const plan = buildAnthropicStructuredOutput(schema, true);
    expect(plan.enabled).toBe(true);
    expect(plan.forced).toBe(false);
    expect(plan.tool).toBeUndefined();
    expect(plan.toolChoice).toBeUndefined();
    expect(plan.promptSuffix).toContain('[结构化输出要求]');
    expect(plan.promptSuffix).toContain(JSON.stringify(schema));
  });

  it('json_object 模式使用通用对象 schema 与 JSON 对象提示', () => {
    expect(normalizeAnthropicInputSchema({ type: 'json_object' })).toEqual({ type: 'object', properties: {} });
    expect(normalizeAnthropicInputSchema(schema)).toBe(schema);
    expect(normalizeAnthropicInputSchema('json')).toEqual({ type: 'object', properties: {} });
    expect(normalizeAnthropicInputSchema(42)).toEqual({ type: 'object', properties: {} });
    expect(buildAnthropicStructuredOutput({ type: 'json_object' }, true).promptSuffix).toContain('JSON 对象');
  });
});

describe('结构化工具输入解析', () => {
  it('对象、数组、合法 JSON 字符串与标量均可序列化', () => {
    expect(stringifyStructuredToolInput({ answer: 'ok' })).toBe('{"answer":"ok"}');
    expect(stringifyStructuredToolInput([1, 2])).toBe('[1,2]');
    expect(stringifyStructuredToolInput('{"answer":"ok"}')).toBe('{"answer":"ok"}');
    expect(stringifyStructuredToolInput('  [1,2]  ')).toBe('[1,2]');
    expect(stringifyStructuredToolInput(3)).toBe('3');
    expect(stringifyStructuredToolInput(true)).toBe('true');
  });

  it('空值与非法 JSON 字符串返回 null', () => {
    expect(stringifyStructuredToolInput(undefined)).toBeNull();
    expect(stringifyStructuredToolInput(null)).toBeNull();
    expect(stringifyStructuredToolInput('')).toBeNull();
    expect(stringifyStructuredToolInput('{bad')).toBeNull();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(stringifyStructuredToolInput(circular)).toBeNull();
  });
});
