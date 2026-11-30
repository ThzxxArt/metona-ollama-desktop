/**
 * Anthropic Messages API 兼容适配器。
 * 把 Ollama 归一化请求转换为 /v1/messages，并解析 Anthropic SSE 事件。
 */

import { buildProviderApiUrl } from '../../shared/ollama-url.js';
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  type OllamaChatRequestBody,
  type OllamaEmbedResponse,
  type OllamaModelsResponse,
  type OllamaShowResponse,
  type OllamaStreamChunk,
  type OllamaTestResult,
} from '../../shared/contracts/ollama.js';
import { loadOllamaSettings } from '../ollama/config.js';
import { getOllamaSecretStore } from '../ollama/secret-store.js';
import { OllamaRequestError } from '../ollama/errors.js';
import { providerFetch, providerJson } from './transport.js';
import { readSse } from './sse.js';
import {
  ANTHROPIC_STRUCTURED_TOOL_NAME,
  buildAnthropicStructuredOutput,
  stringifyStructuredToolInput,
  type AnthropicStructuredOutputPlan,
} from './structured-output.js';
import type { ProviderAdapter } from './provider.js';
import {
  inferProviderCapabilities,
  isRecord,
  normalizeMessages,
  parseToolArguments,
  providerHeaders,
  toAnthropicMessages,
  toAnthropicTools,
  type NormalizedToolCall,
} from './shared.js';

const SERVICE = 'Anthropic 兼容接口';
const providerContextLengths = new Map<string, number>();

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
}

interface AnthropicResponse {
  model?: string;
  content?: unknown[];
  stop_reason?: string;
  usage?: AnthropicUsage;
  error?: { message?: string };
}

function authHeaders(): Record<string, string> {
  const settings = loadOllamaSettings();
  return providerHeaders('anthropic', getOllamaSecretStore().get('anthropic'), settings.anthropicAuthMode);
}

function serviceOptions(signal?: AbortSignal) {
  return { service: SERVICE, signal };
}

function mapStopReason(reason: string | undefined): string {
  if (reason === 'max_tokens') return 'length';
  if (reason === 'tool_use') return 'tool_calls';
  return reason || 'stop';
}

function usageFields(usage: AnthropicUsage | undefined): Partial<OllamaStreamChunk> {
  if (!usage) return {};
  return {
    ...(typeof usage.output_tokens === 'number' && { eval_count: usage.output_tokens }),
    ...(typeof usage.input_tokens === 'number' && { prompt_eval_count: usage.input_tokens }),
    ...(typeof usage.cache_read_input_tokens === 'number' && {
      prompt_eval_cached_count: usage.cache_read_input_tokens,
    }),
  };
}

function buildPayload(
  body: OllamaChatRequestBody,
  stream: boolean,
  structured: AnthropicStructuredOutputPlan,
): Record<string, unknown> {
  const settings = loadOllamaSettings();
  const converted = toAnthropicMessages(normalizeMessages(body.messages));
  const system = [body.system, converted.system, structured.promptSuffix]
    .filter((part): part is string => Boolean(part))
    .join('\n\n');
  const tools = structured.forced && structured.tool ? [structured.tool] : toAnthropicTools(body.tools);
  const maxTokens = settings.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
  const thinkLevel = body.think === true ? 'medium' : typeof body.think === 'string' ? body.think : '';
  const thinkingBudgets: Record<string, number> = { low: 1024, medium: 2048, high: 4096, max: 8192 };
  const levelBudget = thinkingBudgets[thinkLevel] ?? 0;
  // 不按模型名判断；第三方服务当前均支持推理。Anthropic 要求 budget_tokens < max_tokens。
  const thinkingBudget = Math.min(levelBudget, maxTokens - 1024);
  return {
    model: body.model,
    max_tokens: maxTokens,
    messages: converted.messages,
    stream,
    ...(system && { system }),
    ...(tools?.length && { tools }),
    ...(structured.toolChoice && { tool_choice: structured.toolChoice }),
    ...(thinkingBudget >= 1024 ? { thinking: { type: 'enabled', budget_tokens: thinkingBudget } } : {}),
  };
}

function parseToolCalls(content: unknown[] | undefined, excludeStructured: boolean): NormalizedToolCall[] {
  if (!content?.length) return [];
  const out: NormalizedToolCall[] = [];
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'tool_use') continue;
    if (typeof block.name !== 'string' || !block.name) continue;
    if (excludeStructured && block.name === ANTHROPIC_STRUCTURED_TOOL_NAME) continue;
    out.push({
      type: 'function',
      ...(typeof block.id === 'string' && block.id && { id: block.id }),
      function: {
        name: block.name,
        arguments: isRecord(block.input) ? block.input : {},
      },
    });
  }
  return out;
}

function extractStructuredContent(
  content: unknown[] | undefined,
  structured: AnthropicStructuredOutputPlan,
): string | null {
  if (!structured.forced || !content?.length) return null;
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'tool_use' || block.name !== ANTHROPIC_STRUCTURED_TOOL_NAME) continue;
    return stringifyStructuredToolInput(block.input);
  }
  return null;
}

function toOllamaResponse(
  body: OllamaChatRequestBody,
  data: AnthropicResponse,
  structured: AnthropicStructuredOutputPlan,
): OllamaStreamChunk {
  let content = '';
  let thinking = '';
  if (Array.isArray(data.content)) {
    for (const block of data.content) {
      if (!isRecord(block)) continue;
      if (block.type === 'text' && typeof block.text === 'string') content += block.text;
      if (block.type === 'thinking' && typeof block.thinking === 'string') thinking += block.thinking;
    }
  }
  const structuredContent = extractStructuredContent(data.content, structured);
  const toolCalls = parseToolCalls(data.content, structured.forced);
  return {
    model: data.model || body.model,
    message: {
      role: 'assistant',
      content: structuredContent ?? content,
      ...(thinking && { thinking }),
      ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
    },
    done: true,
    done_reason: structuredContent !== null ? 'stop' : mapStopReason(data.stop_reason),
    ...usageFields(data.usage),
  };
}

function readContextLength(item: Record<string, unknown>): number | undefined {
  for (const key of ['context_length', 'context_window']) {
    const raw = item[key];
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
    if (Number.isFinite(value) && value > 0) return Math.round(value);
  }
  return undefined;
}

export async function listModels(): Promise<OllamaModelsResponse> {
  const settings = loadOllamaSettings();
  const url = buildProviderApiUrl(settings.anthropicUrl, '/models');
  const data = await providerJson<{ data?: unknown[] }>(
    url,
    { method: 'GET', headers: authHeaders() },
    serviceOptions(),
  );
  const models: Array<{ name: string }> = [];
  if (Array.isArray(data.data)) {
    for (const item of data.data) {
      if (!isRecord(item) || typeof item.id !== 'string') continue;
      const contextLength = readContextLength(item);
      if (contextLength !== undefined) providerContextLengths.set(item.id, contextLength);
      models.push({ name: item.id });
    }
  }
  return { models };
}

export async function testConnection(): Promise<OllamaTestResult> {
  const started = Date.now();
  try {
    const models = await listModels();
    return {
      ok: true,
      provider: 'anthropic',
      version: 'compatible',
      modelCount: models.models.length,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    if (err instanceof OllamaRequestError) {
      return { ok: false, provider: 'anthropic', error: err.message, errorKind: err.kind };
    }
    return { ok: false, provider: 'anthropic', error: (err as Error).message, errorKind: 'unknown' };
  }
}

export async function showModel(model: string): Promise<OllamaShowResponse> {
  // /v1/models 不保证返回上下文长度；只使用服务端真实返回值，不把用户设置伪造成模型上限。
  const contextLength = providerContextLengths.get(model);
  return {
    capabilities: inferProviderCapabilities(model),
    model_info: contextLength !== undefined ? { 'provider.context_length': contextLength } : {},
  };
}

export async function chat(body: OllamaChatRequestBody, signal?: AbortSignal): Promise<OllamaStreamChunk> {
  const settings = loadOllamaSettings();
  const url = buildProviderApiUrl(settings.anthropicUrl, '/messages');
  const structured = buildAnthropicStructuredOutput(body.format, Boolean(toAnthropicTools(body.tools)?.length));
  const data = await providerJson<AnthropicResponse>(
    url,
    {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(buildPayload(body, false, structured)),
      signal,
    },
    serviceOptions(signal),
  );
  if (data.error?.message) throw new OllamaRequestError(data.error.message, 'server');
  return toOllamaResponse(body, data, structured);
}

export async function chatStream(
  body: OllamaChatRequestBody,
  onChunk: (chunk: OllamaStreamChunk) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  const settings = loadOllamaSettings();
  const url = buildProviderApiUrl(settings.anthropicUrl, '/messages');
  const structured = buildAnthropicStructuredOutput(body.format, Boolean(toAnthropicTools(body.tools)?.length));
  const response = await providerFetch(
    url,
    {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(buildPayload(body, true, structured)),
      signal,
    },
    serviceOptions(signal),
  );

  interface ToolAccumulator {
    id: string;
    name: string;
    initialInput: Record<string, unknown>;
    partialJson: string;
  }

  const tools = new Map<number, ToolAccumulator>();
  let structuredIndex: number | null = null;
  let structuredInitial: unknown;
  let structuredPartial = '';
  let bufferedText = '';
  let finishReason = '';
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cachedTokens: number | undefined;
  let emitted = false;

  const emitDone = (): void => {
    if (emitted) return;
    emitted = true;
    let content: string | undefined;
    if (structured.forced) {
      // 强制内部工具：message_stop 时把 input_json_delta 累积成最终 JSON。
      let parsed: string | null = null;
      if (structuredPartial) {
        parsed = stringifyStructuredToolInput(structuredPartial);
      } else if (structuredInitial !== undefined) {
        parsed = stringifyStructuredToolInput(structuredInitial);
      }
      // 解析失败或服务端忽略 tool_choice 时回退到文本内容。
      content = parsed ?? bufferedText;
    }
    const parsedCalls: NormalizedToolCall[] = structured.forced
      ? []
      : [...tools.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, entry]) => ({
            type: 'function' as const,
            ...(entry.id && { id: entry.id }),
            function: {
              name: entry.name,
              arguments: entry.partialJson ? parseToolArguments(entry.partialJson) : entry.initialInput,
            },
          }))
          .filter((call) => call.function.name);
    onChunk({
      model: body.model,
      message: {
        role: 'assistant',
        ...(content !== undefined && { content }),
        ...(parsedCalls.length > 0 && { tool_calls: parsedCalls }),
      },
      done: true,
      done_reason: structured.forced ? 'stop' : mapStopReason(finishReason),
      ...usageFields({
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        cache_read_input_tokens: cachedTokens,
      }),
    });
  };

  await readSse(
    response,
    ({ event, data }) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (!isRecord(parsed)) return;
      const type = typeof parsed.type === 'string' ? parsed.type : event;
      if (type === 'error') {
        const error = isRecord(parsed.error) ? parsed.error : null;
        throw new OllamaRequestError(
          typeof error?.message === 'string' ? error.message : 'Anthropic 流式请求失败',
          'server',
        );
      }
      if (type === 'message_start') {
        const message = isRecord(parsed.message) ? parsed.message : null;
        const usage = message && isRecord(message.usage) ? message.usage : null;
        if (usage && typeof usage.input_tokens === 'number') inputTokens = usage.input_tokens;
        if (usage && typeof usage.cache_read_input_tokens === 'number') cachedTokens = usage.cache_read_input_tokens;
        return;
      }
      if (type === 'content_block_start') {
        const index = typeof parsed.index === 'number' ? parsed.index : 0;
        const block = isRecord(parsed.content_block) ? parsed.content_block : null;
        if (block?.type === 'tool_use') {
          if (structured.forced && block.name === ANTHROPIC_STRUCTURED_TOOL_NAME) {
            structuredIndex = index;
            structuredInitial = block.input;
            return;
          }
          tools.set(index, {
            id: typeof block.id === 'string' ? block.id : '',
            name: typeof block.name === 'string' ? block.name : '',
            initialInput: isRecord(block.input) ? block.input : {},
            partialJson: '',
          });
        }
        return;
      }
      if (type === 'content_block_delta') {
        const delta = isRecord(parsed.delta) ? parsed.delta : null;
        if (!delta) return;
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          if (structured.forced) bufferedText += delta.text;
          else onChunk({ message: { role: 'assistant', content: delta.text } });
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
          onChunk({ message: { role: 'assistant', thinking: delta.thinking } });
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          const index = typeof parsed.index === 'number' ? parsed.index : 0;
          if (structuredIndex !== null && index === structuredIndex) {
            structuredPartial += delta.partial_json;
          } else {
            const entry = tools.get(index);
            if (entry) entry.partialJson += delta.partial_json;
          }
        }
        return;
      }
      if (type === 'message_delta') {
        const delta = isRecord(parsed.delta) ? parsed.delta : null;
        if (delta && typeof delta.stop_reason === 'string') finishReason = delta.stop_reason;
        const usage = isRecord(parsed.usage) ? parsed.usage : null;
        if (usage && typeof usage.output_tokens === 'number') outputTokens = usage.output_tokens;
        return;
      }
      if (type === 'message_stop') emitDone();
    },
    signal,
  );

  if (!signal?.aborted) emitDone();
}

export async function embed(_model: string, _input: string): Promise<OllamaEmbedResponse> {
  throw new OllamaRequestError('Anthropic 兼容接口不提供 embeddings 接口，将回退关键词记忆检索', 'not-found');
}

export const anthropicAdapter: ProviderAdapter = {
  listModels,
  testConnection,
  showModel,
  embed,
  chat,
  chatStream,
};
