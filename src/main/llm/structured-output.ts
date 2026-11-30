/**
 * 第三方 LLM 结构化输出转换。
 *
 * - OpenAI：Ollama `format` → `response_format`；json_schema 可降级为 json_object。
 * - Anthropic：无业务工具时启用强制内部工具；有业务工具时回退提示词约束。
 * - 两种协议都不按模型名判断能力，也不修改 schema 内容。
 */

import { isRecord, type AnthropicTool } from './shared.js';

export const OPENAI_STRUCTURED_SCHEMA_NAME = 'metona_schema';
export const ANTHROPIC_STRUCTURED_TOOL_NAME = '__metona_structured_output';
export const ANTHROPIC_STRUCTURED_TOOL_DESCRIPTION = 'Return the structured result. Do not output anything else.';

const GENERIC_OBJECT_SCHEMA: Record<string, unknown> = { type: 'object', properties: {} };

export type OpenAIResponseFormatMode = 'json_schema' | 'json_object' | 'none';

export type OpenAIResponseFormat =
  | { type: 'json_object' }
  | {
      type: 'json_schema';
      json_schema: {
        name: string;
        schema: Record<string, unknown>;
        strict: boolean;
      };
    };

function isJsonObjectFormat(format: unknown): boolean {
  if (format === 'json') return true;
  return isRecord(format) && format.type === 'json_object';
}

/**
 * 将 Ollama `format` 转为 OpenAI Chat Completions 的 `response_format`。
 * `{ type: 'json_object' }` 原样；JSON Schema 包装为 json_schema（strict=false）。
 */
export function toOpenAIResponseFormat(format: unknown): OpenAIResponseFormat | undefined {
  if (format === undefined || format === null) return undefined;
  if (isJsonObjectFormat(format)) return { type: 'json_object' };

  if (!isRecord(format)) return undefined;
  if (format.type === 'json_schema' && isRecord(format.json_schema)) {
    const name = typeof format.json_schema.name === 'string' ? format.json_schema.name : OPENAI_STRUCTURED_SCHEMA_NAME;
    const schema =
      typeof format.json_schema.schema === 'object' && format.json_schema.schema !== null
        ? (format.json_schema.schema as Record<string, unknown>)
        : GENERIC_OBJECT_SCHEMA;
    return {
      type: 'json_schema',
      json_schema: {
        name,
        schema,
        strict: format.json_schema.strict === true,
      },
    };
  }

  return {
    type: 'json_schema',
    json_schema: {
      name: OPENAI_STRUCTURED_SCHEMA_NAME,
      schema: format,
      strict: false,
    },
  };
}

export function openAIResponseFormatMode(format: OpenAIResponseFormat | undefined): OpenAIResponseFormatMode {
  if (!format) return 'none';
  return format.type === 'json_schema' ? 'json_schema' : 'json_object';
}

/** 降级顺序：json_schema → json_object → 不传。 */
export function downgradeOpenAIResponseFormat(
  format: OpenAIResponseFormat | undefined,
): OpenAIResponseFormat | undefined {
  if (!format) return undefined;
  if (format.type === 'json_schema') return { type: 'json_object' };
  return undefined;
}

/** Anthropic 的 input_schema 必须是 JSON Schema；json_object 模式使用通用对象 schema。 */
export function normalizeAnthropicInputSchema(format: unknown): Record<string, unknown> {
  if (isJsonObjectFormat(format)) return { ...GENERIC_OBJECT_SCHEMA };
  if (isRecord(format)) return format;
  return { ...GENERIC_OBJECT_SCHEMA };
}

function structuredPrompt(format: unknown): string {
  if (format === undefined || format === null) return '';
  if (isJsonObjectFormat(format)) {
    return '\n\n[结构化输出要求]\n你必须只输出一个 JSON 对象，不要输出 Markdown 代码块、解释或其他文字。';
  }
  return (
    '\n\n[结构化输出要求]\n' +
    '你必须只输出一个 JSON 值，且严格符合以下 JSON Schema；不要输出 Markdown 代码块、解释或其他文字。\n' +
    JSON.stringify(format)
  );
}

export interface AnthropicStructuredOutputPlan {
  /** body.format 是否生效 */
  enabled: boolean;
  /** 是否使用强制内部工具（没有业务 tools 时） */
  forced: boolean;
  tool?: AnthropicTool;
  toolChoice?: { type: 'tool'; name: string };
  /** 有业务 tools 时追加到 system 的约束 */
  promptSuffix: string;
}

/**
 * 构建 Anthropic 结构化输出方案。
 * 业务 tools 与强制 tool_choice 冲突，因此有业务 tools 时退回提示词约束。
 */
export function buildAnthropicStructuredOutput(
  format: unknown,
  hasBusinessTools: boolean,
): AnthropicStructuredOutputPlan {
  if (format === undefined || format === null) {
    return { enabled: false, forced: false, promptSuffix: '' };
  }
  if (hasBusinessTools) {
    return { enabled: true, forced: false, promptSuffix: structuredPrompt(format) };
  }
  return {
    enabled: true,
    forced: true,
    tool: {
      name: ANTHROPIC_STRUCTURED_TOOL_NAME,
      description: ANTHROPIC_STRUCTURED_TOOL_DESCRIPTION,
      input_schema: normalizeAnthropicInputSchema(format),
    },
    toolChoice: { type: 'tool', name: ANTHROPIC_STRUCTURED_TOOL_NAME },
    promptSuffix: '',
  };
}

/**
 * 把 Anthropic tool_use.input 收敛为 JSON 字符串。
 * 解析失败返回 null，由调用方回退到普通文本内容。
 */
export function stringifyStructuredToolInput(input: unknown): string | null {
  if (isRecord(input) || Array.isArray(input)) {
    try {
      return JSON.stringify(input);
    } catch {
      return null;
    }
  }
  if (typeof input === 'string') {
    const text = input.trim();
    if (!text) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      return JSON.stringify(parsed);
    } catch {
      return null;
    }
  }
  if (typeof input === 'number' || typeof input === 'boolean') return JSON.stringify(input);
  return null;
}
