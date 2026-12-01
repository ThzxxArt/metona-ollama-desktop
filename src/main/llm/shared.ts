/**
 * 第三方 LLM 协议适配的共享转换：
 * - Ollama 归一化消息 → OpenAI Chat Completions / Anthropic Messages
 * - 工具定义与工具调用 ID 配对
 * - 模型能力推断与认证头
 */

import type { AnthropicAuthMode, LlmProvider } from '../../shared/contracts/ollama.js';

export interface NormalizedToolCall {
  type?: 'function';
  /** 服务端返回的真实调用 ID；旧 DB 数据可能没有 */
  id?: string;
  function: {
    name: string;
    arguments: unknown;
  };
}

export interface NormalizedMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  images?: string[];
  thinking?: string;
  tool_calls?: NormalizedToolCall[];
  tool_name?: string;
  /** 工具结果对应 assistant.tool_calls[].id；旧 DB 数据可能没有 */
  tool_call_id?: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseToolArguments(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isRecord(value) ? value : {};
}

function parseToolCall(value: unknown): NormalizedToolCall | null {
  if (!isRecord(value)) return null;
  const fn = value.function;
  if (!isRecord(fn) || typeof fn.name !== 'string' || !fn.name) return null;
  return {
    type: 'function',
    ...(typeof value.id === 'string' && value.id && { id: value.id }),
    function: { name: fn.name, arguments: fn.arguments },
  };
}

/** 把 IPC 传入的 unknown[] 收敛为可安全转换的消息结构 */
export function normalizeMessages(raw: unknown[]): NormalizedMessage[] {
  const out: NormalizedMessage[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const role = item.role;
    if (role !== 'user' && role !== 'assistant' && role !== 'system' && role !== 'tool') continue;
    const images = Array.isArray(item.images)
      ? item.images.filter((image): image is string => typeof image === 'string' && image.length > 0)
      : undefined;
    const toolCalls = Array.isArray(item.tool_calls)
      ? item.tool_calls.map(parseToolCall).filter((call): call is NormalizedToolCall => call !== null)
      : undefined;
    out.push({
      role,
      content: typeof item.content === 'string' ? item.content : '',
      ...(images?.length && { images }),
      ...(typeof item.thinking === 'string' && item.thinking && { thinking: item.thinking }),
      ...(toolCalls?.length && { tool_calls: toolCalls }),
      ...(typeof item.tool_name === 'string' && item.tool_name && { tool_name: item.tool_name }),
      ...(typeof item.tool_call_id === 'string' && item.tool_call_id && { tool_call_id: item.tool_call_id }),
    });
  }
  return out;
}

function imageMediaType(base64: string): string {
  if (base64.startsWith('/9j/')) return 'image/jpeg';
  if (base64.startsWith('iVBOR')) return 'image/png';
  if (base64.startsWith('R0lG')) return 'image/gif';
  if (base64.startsWith('UklG')) return 'image/webp';
  return 'image/jpeg';
}

function imageDataUrl(base64: string): string {
  return `data:${imageMediaType(base64)};base64,${base64}`;
}

export interface OpenAIContentPartText {
  type: 'text';
  text: string;
}

export interface OpenAIContentPartImage {
  type: 'image_url';
  image_url: { url: string };
}

export type OpenAIContentPart = OpenAIContentPartText | OpenAIContentPartImage;

export interface OpenAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | OpenAIContentPart[] | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

interface PendingToolId {
  id: string;
  name: string;
}

/**
 * 工具结果配对：优先真实 tool_call_id，其次同名未消费调用，最后按顺序。
 * 旧 DB JSON 没有 ID 时仍能按名称/顺序配对。
 */
function takePendingTool(
  pending: PendingToolId[],
  toolCallId: string | undefined,
  toolName: string | undefined,
): PendingToolId | undefined {
  if (toolCallId) {
    const index = pending.findIndex((entry) => entry.id === toolCallId);
    if (index >= 0) return pending.splice(index, 1)[0];
  }
  if (toolName) {
    const index = pending.findIndex((entry) => entry.name === toolName);
    if (index >= 0) return pending.splice(index, 1)[0];
  }
  return pending.splice(0, 1)[0];
}

/**
 * 修复工具消息配对：第三方协议要求 assistant.tool_calls 与后续 tool 结果成对出现。
 *
 * - 缺失 tool_call_id 的调用补齐稳定 ID；
 * - 只保留有对应结果的 tool_calls，缺失结果的调用从 assistant 中移除；
 * - 没有对应 assistant 调用的孤立 tool 消息直接丢弃；
 * - 保留真实结果的顺序，不伪造结果。
 */
export function repairToolMessagePairs(messages: NormalizedMessage[]): NormalizedMessage[] {
  const usedIds = new Set<string>();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      if (call.id) usedIds.add(call.id);
    }
  }
  let autoId = 0;
  const nextId = (): string => {
    let id: string;
    do {
      autoId += 1;
      id = `call_${autoId}`;
    } while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };

  const out: NormalizedMessage[] = [];
  let i = 0;
  while (i < messages.length) {
    const message = messages[i];

    // 孤立 tool 消息：没有紧邻的 assistant.tool_calls 消费它。
    if (message.role === 'tool') {
      i += 1;
      continue;
    }

    if (message.role !== 'assistant' || !message.tool_calls?.length) {
      out.push(message);
      i += 1;
      continue;
    }

    let j = i + 1;
    const toolMessages: NormalizedMessage[] = [];
    while (j < messages.length && messages[j].role === 'tool') {
      toolMessages.push(messages[j]);
      j += 1;
    }

    const calls = message.tool_calls.map((call) => ({ ...call, id: call.id || nextId() }));
    const matched = new Set<string>();
    const keptTools: NormalizedMessage[] = [];

    for (const tool of toolMessages) {
      let index = -1;
      if (tool.tool_call_id) {
        index = calls.findIndex((call) => !matched.has(call.id!) && call.id === tool.tool_call_id);
      }
      if (index < 0 && tool.tool_name) {
        index = calls.findIndex((call) => !matched.has(call.id!) && call.function.name === tool.tool_name);
      }
      if (index < 0) index = calls.findIndex((call) => !matched.has(call.id!));
      if (index < 0) continue;

      const call = calls[index];
      matched.add(call.id!);
      keptTools.push({ ...tool, tool_call_id: call.id });
    }

    const keptCalls = calls.filter((call) => matched.has(call.id!));
    if (keptCalls.length > 0) {
      out.push({ ...message, tool_calls: keptCalls });
    } else if (message.content) {
      const { tool_calls: _dropped, ...rest } = message;
      out.push(rest);
    }

    out.push(...keptTools);
    i = j;
  }

  return out;
}

/**
 * 将 Ollama 风格历史转换为 OpenAI Chat Completions 消息。
 * 服务端返回的真实 tool_call id 优先；缺失时才生成 call_N。
 */
export function toOpenAIMessages(messages: NormalizedMessage[]): OpenAIMessage[] {
  const repaired = repairToolMessagePairs(messages);
  const out: OpenAIMessage[] = [];
  const pending: PendingToolId[] = [];
  let counter = 0;

  for (const message of repaired) {
    if (message.role === 'system') {
      out.push({ role: 'system', content: message.content });
      continue;
    }

    if (message.role === 'assistant') {
      const toolCalls: OpenAIToolCall[] = (message.tool_calls ?? []).map((call) => {
        counter += 1;
        const id = call.id || `call_${counter}`;
        pending.push({ id, name: call.function.name });
        return {
          id,
          type: 'function',
          function: {
            name: call.function.name,
            arguments: JSON.stringify(parseToolArguments(call.function.arguments)),
          },
        };
      });
      out.push({
        role: 'assistant',
        content: toolCalls.length > 0 ? message.content || null : message.content,
        ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
      });
      continue;
    }

    if (message.role === 'tool') {
      const pendingTool = takePendingTool(pending, message.tool_call_id, message.tool_name);
      out.push({
        role: 'tool',
        tool_call_id: pendingTool?.id ?? message.tool_call_id ?? `call_${++counter}`,
        content: message.content,
      });
      continue;
    }

    if (message.images?.length) {
      const parts: OpenAIContentPart[] = [];
      if (message.content) parts.push({ type: 'text', text: message.content });
      for (const image of message.images) {
        parts.push({ type: 'image_url', image_url: { url: imageDataUrl(image) } });
      }
      out.push({ role: 'user', content: parts });
    } else {
      out.push({ role: 'user', content: message.content });
    }
  }

  return out;
}

export type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

export interface AnthropicRequestMessages {
  system: string;
  messages: AnthropicMessage[];
}

function pushAnthropicMessage(
  messages: AnthropicMessage[],
  role: 'user' | 'assistant',
  blocks: AnthropicContentBlock[],
): void {
  if (blocks.length === 0) return;
  const last = messages[messages.length - 1];
  if (last && last.role === role) {
    last.content.push(...blocks);
    return;
  }
  messages.push({ role, content: blocks });
}

/** 将 Ollama 风格历史转换为 Anthropic Messages 消息与顶层 system */
export function toAnthropicMessages(messages: NormalizedMessage[]): AnthropicRequestMessages {
  const repaired = repairToolMessagePairs(messages);
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];
  const pending: PendingToolId[] = [];
  let counter = 0;

  for (const message of repaired) {
    if (message.role === 'system') {
      if (message.content) systemParts.push(message.content);
      continue;
    }

    if (message.role === 'assistant') {
      const blocks: AnthropicContentBlock[] = [];
      if (message.content) blocks.push({ type: 'text', text: message.content });
      for (const call of message.tool_calls ?? []) {
        counter += 1;
        const id = call.id || `call_${counter}`;
        pending.push({ id, name: call.function.name });
        blocks.push({
          type: 'tool_use',
          id,
          name: call.function.name,
          input: parseToolArguments(call.function.arguments),
        });
      }
      pushAnthropicMessage(out, 'assistant', blocks);
      continue;
    }

    if (message.role === 'tool') {
      const pendingTool = takePendingTool(pending, message.tool_call_id, message.tool_name);
      const toolUseId = pendingTool?.id ?? message.tool_call_id ?? `call_${++counter}`;
      pushAnthropicMessage(out, 'user', [{ type: 'tool_result', tool_use_id: toolUseId, content: message.content }]);
      continue;
    }

    const blocks: AnthropicContentBlock[] = [];
    if (message.content) blocks.push({ type: 'text', text: message.content });
    for (const image of message.images ?? []) {
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: imageMediaType(image), data: image },
      });
    }
    pushAnthropicMessage(out, 'user', blocks);
  }

  return { system: systemParts.join('\n\n'), messages: out };
}

export interface AnthropicTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** 把 Agent 的 OpenAI 风格工具定义转换为 Anthropic tools */
export function toAnthropicTools(tools: unknown[] | undefined): AnthropicTool[] | undefined {
  if (!tools?.length) return undefined;
  const out: AnthropicTool[] = [];
  for (const tool of tools) {
    if (!isRecord(tool)) continue;
    const fn = tool.function;
    if (!isRecord(fn) || typeof fn.name !== 'string' || !fn.name) continue;
    out.push({
      name: fn.name,
      description: typeof fn.description === 'string' ? fn.description : '',
      input_schema: isRecord(fn.parameters) ? fn.parameters : { type: 'object', properties: {} },
    });
  }
  return out.length > 0 ? out : undefined;
}

/** 第三方接口没有统一的模型能力字段；不维护模型名清单，统一开放完整能力 */
export function inferProviderCapabilities(_model: string): string[] {
  // 第三方服务商当前不存在不支持图片/推理的模型，统一开放完整能力，
  // 避免按模型名推断导致上传与 Think 档位被误禁用。
  return ['completion', 'tools', 'vision', 'thinking'];
}

export function providerHeaders(
  provider: LlmProvider,
  apiKey: string | null,
  anthropicAuthMode: AnthropicAuthMode = 'x-api-key',
): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = String(apiKey || '').trim();
  if (!key) return headers;
  if (provider === 'anthropic') {
    // 官方 Anthropic 默认 x-api-key；自建 Bearer 网关可按设置切换，不再无条件双发。
    if (anthropicAuthMode !== 'bearer') headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    if (anthropicAuthMode !== 'x-api-key') headers.Authorization = `Bearer ${key}`;
  } else {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}
