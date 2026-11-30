/**
 * OpenAI Chat Completions 兼容适配器。
 * 负责把 Ollama 归一化请求转换为 /v1/chat/completions，并把响应/SSE
 * 转回渲染层现有的 OllamaStreamChunk 结构。
 */

import { randomUUID } from 'node:crypto';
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
  downgradeOpenAIResponseFormat,
  toOpenAIResponseFormat,
  type OpenAIResponseFormat,
} from './structured-output.js';
import type { ProviderAdapter } from './provider.js';
import {
  inferProviderCapabilities,
  isRecord,
  normalizeMessages,
  parseToolArguments,
  providerHeaders,
  toOpenAIMessages,
  type NormalizedToolCall,
} from './shared.js';

const SERVICE = 'OpenAI 兼容接口';
const MAX_FALLBACK_ATTEMPTS = 8;

interface OpenAIUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

interface OpenAIRawToolCall {
  id?: string;
  index?: number;
  function?: { name?: string; arguments?: string };
}

interface OpenAIMessageResponse {
  content?: string | null;
  reasoning_content?: string;
  reasoning?: string;
  tool_calls?: OpenAIRawToolCall[];
}

interface OpenAIChoice {
  message?: OpenAIMessageResponse;
  delta?: OpenAIMessageResponse;
  finish_reason?: string | null;
}

interface OpenAIChatResponse {
  model?: string;
  choices?: OpenAIChoice[];
  usage?: OpenAIUsage;
}

type TokenField = 'max_tokens' | 'max_completion_tokens';

interface OpenAIRequestConfig {
  tokenField: TokenField;
  responseFormat?: OpenAIResponseFormat;
  includeReasoning: boolean;
  includeStreamUsage: boolean;
}

const DEFAULT_SESSION_ID: string = randomUUID();
const providerContextLengths = new Map<string, number>();

const RESPONSE_FORMAT_ERROR = /\b(?:response_format|json_schema)\b/i;
const STREAM_OPTIONS_ERROR = /\b(?:stream_options|include_usage)\b/i;
const REASONING_EFFORT_ERROR = /\breasoning_effort\b/i;
const MAX_TOKENS_ERROR = /\b(?:max_tokens|max_completion_tokens)\b/i;

function authHeaders(sessionId: string = DEFAULT_SESSION_ID): Record<string, string> {
  const headers = providerHeaders('openai', getOllamaSecretStore().get('openai'));
  headers['User-Agent'] = 'Metona-Ollama-Desktop';
  // OpenCode Go 要求每个会话携带稳定 ID；其他 OpenAI 兼容服务会忽略此头。
  headers['x-opencode-session'] = sessionId;
  return headers;
}

function serviceOptions(signal?: AbortSignal) {
  return { service: SERVICE, signal };
}

function mapFinishReason(reason: string | null | undefined): string {
  if (reason === 'length') return 'length';
  if (reason === 'tool_calls') return 'tool_calls';
  return reason || 'stop';
}

function usageFields(usage: OpenAIUsage | undefined): Partial<OllamaStreamChunk> {
  if (!usage) return {};
  return {
    ...(typeof usage.completion_tokens === 'number' && { eval_count: usage.completion_tokens }),
    ...(typeof usage.prompt_tokens === 'number' && { prompt_eval_count: usage.prompt_tokens }),
    ...(typeof usage.prompt_tokens_details?.cached_tokens === 'number' && {
      prompt_eval_cached_count: usage.prompt_tokens_details.cached_tokens,
    }),
  };
}

function reasoningEffortFor(body: OllamaChatRequestBody): string {
  return body.think === true ? 'medium' : typeof body.think === 'string' ? body.think : '';
}

function parseToolCalls(raw: OpenAIRawToolCall[] | undefined): NormalizedToolCall[] {
  if (!raw?.length) return [];
  const out: NormalizedToolCall[] = [];
  for (const call of raw) {
    const name = call.function?.name;
    if (!name) continue;
    out.push({
      type: 'function',
      ...(typeof call.id === 'string' && call.id && { id: call.id }),
      function: { name, arguments: parseToolArguments(call.function?.arguments) },
    });
  }
  return out;
}

function initialRequestConfig(body: OllamaChatRequestBody, stream: boolean): OpenAIRequestConfig {
  return {
    tokenField: 'max_tokens',
    responseFormat: toOpenAIResponseFormat(body.format),
    includeReasoning: Boolean(reasoningEffortFor(body)),
    includeStreamUsage: stream,
  };
}

function buildPayload(
  body: OllamaChatRequestBody,
  stream: boolean,
  config: OpenAIRequestConfig,
): Record<string, unknown> {
  const settings = loadOllamaSettings();
  const messages = toOpenAIMessages(normalizeMessages(body.messages));
  if (body.system) messages.unshift({ role: 'system', content: body.system });
  const maxOutputTokens = settings.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
  const reasoningEffort = reasoningEffortFor(body);
  return {
    model: body.model,
    messages,
    stream,
    [config.tokenField]: maxOutputTokens,
    ...(config.includeReasoning && reasoningEffort && { reasoning_effort: reasoningEffort }),
    ...(config.responseFormat && { response_format: config.responseFormat }),
    ...(stream && config.includeStreamUsage && { stream_options: { include_usage: true } }),
    ...(body.tools?.length && { tools: body.tools, tool_choice: 'auto' }),
  };
}

function isRetryableStatus(err: unknown): err is OllamaRequestError {
  return err instanceof OllamaRequestError && (err.status === 400 || err.status === 422);
}

/**
 * 仅当 400/422 的错误明确指向对应字段时才回退。
 * 回退顺序：response_format json_schema → json_object → 不传；
 * stream_options → 不传；reasoning_effort → 不传；max_tokens → max_completion_tokens。
 */
function nextRequestConfig(err: unknown, config: OpenAIRequestConfig, stream: boolean): OpenAIRequestConfig | null {
  if (!isRetryableStatus(err)) return null;
  const message = err.message;
  if (config.responseFormat !== undefined && RESPONSE_FORMAT_ERROR.test(message)) {
    return { ...config, responseFormat: downgradeOpenAIResponseFormat(config.responseFormat) };
  }
  if (stream && config.includeStreamUsage && STREAM_OPTIONS_ERROR.test(message)) {
    return { ...config, includeStreamUsage: false };
  }
  if (config.includeReasoning && REASONING_EFFORT_ERROR.test(message)) {
    return { ...config, includeReasoning: false };
  }
  if (config.tokenField === 'max_tokens' && MAX_TOKENS_ERROR.test(message)) {
    return { ...config, tokenField: 'max_completion_tokens' };
  }
  return null;
}

function toOllamaResponse(body: OllamaChatRequestBody, data: OpenAIChatResponse): OllamaStreamChunk {
  const choice = data.choices?.[0];
  const message = choice?.message;
  const content = typeof message?.content === 'string' ? message.content : '';
  const thinking = message?.reasoning_content || message?.reasoning || '';
  const toolCalls = parseToolCalls(message?.tool_calls);
  return {
    model: data.model || body.model,
    message: {
      role: 'assistant',
      content,
      ...(thinking && { thinking }),
      ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
    },
    done: true,
    done_reason: mapFinishReason(choice?.finish_reason),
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
  const url = buildProviderApiUrl(settings.openaiUrl, '/models');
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
      provider: 'openai',
      version: 'compatible',
      modelCount: models.models.length,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    if (err instanceof OllamaRequestError) {
      return { ok: false, provider: 'openai', error: err.message, errorKind: err.kind };
    }
    return { ok: false, provider: 'openai', error: (err as Error).message, errorKind: 'unknown' };
  }
}

export async function showModel(model: string): Promise<OllamaShowResponse> {
  // 第三方 /models 不保证返回上下文长度；只使用服务端真实返回值，不把用户设置伪造成模型上限。
  const contextLength = providerContextLengths.get(model);
  return {
    capabilities: inferProviderCapabilities(model),
    model_info: contextLength !== undefined ? { 'provider.context_length': contextLength } : {},
  };
}

export async function chat(body: OllamaChatRequestBody, signal?: AbortSignal): Promise<OllamaStreamChunk> {
  const settings = loadOllamaSettings();
  const url = buildProviderApiUrl(settings.openaiUrl, '/chat/completions');
  let config = initialRequestConfig(body, false);
  let lastError: unknown;

  for (let attempt = 0; attempt < MAX_FALLBACK_ATTEMPTS; attempt += 1) {
    try {
      const data = await providerJson<OpenAIChatResponse>(
        url,
        {
          method: 'POST',
          headers: authHeaders(body.session_id),
          body: JSON.stringify(buildPayload(body, false, config)),
          signal,
        },
        serviceOptions(signal),
      );
      return toOllamaResponse(body, data);
    } catch (err) {
      lastError = err;
      if (signal?.aborted) throw err;
      const next = nextRequestConfig(err, config, false);
      if (!next) throw err;
      config = next;
    }
  }
  throw lastError ?? new OllamaRequestError(`${SERVICE} 请求失败`, 'unknown');
}

export async function chatStream(
  body: OllamaChatRequestBody,
  onChunk: (chunk: OllamaStreamChunk) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  const settings = loadOllamaSettings();
  const url = buildProviderApiUrl(settings.openaiUrl, '/chat/completions');
  let emittedAny = false;
  const emit = (chunk: OllamaStreamChunk): void => {
    emittedAny = true;
    onChunk(chunk);
  };

  const streamOnce = async (config: OpenAIRequestConfig): Promise<void> => {
    const response = await providerFetch(
      url,
      {
        method: 'POST',
        headers: authHeaders(body.session_id),
        body: JSON.stringify(buildPayload(body, true, config)),
        signal,
      },
      serviceOptions(signal),
    );

    const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();
    let finishReason = '';
    let usage: OpenAIUsage | undefined;

    await readSse(
      response,
      ({ data }) => {
        if (data.trim() === '[DONE]') return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          return;
        }
        if (!isRecord(parsed)) return;
        if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
          throw new OllamaRequestError(parsed.error.message, 'server');
        }
        if (isRecord(parsed.usage)) usage = parsed.usage as OpenAIUsage;
        const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
        for (const rawChoice of choices) {
          if (!isRecord(rawChoice)) continue;
          const delta = isRecord(rawChoice.delta) ? rawChoice.delta : null;
          if (delta) {
            if (typeof delta.content === 'string' && delta.content) {
              emit({ message: { role: 'assistant', content: delta.content } });
            }
            const reasoning =
              typeof delta.reasoning_content === 'string'
                ? delta.reasoning_content
                : typeof delta.reasoning === 'string'
                  ? delta.reasoning
                  : '';
            if (reasoning) emit({ message: { role: 'assistant', thinking: reasoning } });
            const rawToolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
            for (const rawCall of rawToolCalls) {
              if (!isRecord(rawCall)) continue;
              const index = typeof rawCall.index === 'number' ? rawCall.index : 0;
              const entry = toolCalls.get(index) ?? { id: '', name: '', arguments: '' };
              const fn = isRecord(rawCall.function) ? rawCall.function : null;
              if (!entry.id && typeof rawCall.id === 'string' && rawCall.id) entry.id = rawCall.id;
              if (fn && typeof fn.name === 'string') entry.name += fn.name;
              if (fn && typeof fn.arguments === 'string') entry.arguments += fn.arguments;
              toolCalls.set(index, entry);
            }
          }
          if (typeof rawChoice.finish_reason === 'string') finishReason = rawChoice.finish_reason;
        }
      },
      signal,
    );

    if (signal?.aborted) return;
    const parsedCalls: NormalizedToolCall[] = [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, entry]) => ({
        type: 'function' as const,
        ...(entry.id && { id: entry.id }),
        function: { name: entry.name, arguments: parseToolArguments(entry.arguments) },
      }))
      .filter((call) => call.function.name);
    emit({
      model: body.model,
      message: {
        role: 'assistant',
        ...(parsedCalls.length > 0 && { tool_calls: parsedCalls }),
      },
      done: true,
      done_reason: mapFinishReason(finishReason),
      ...usageFields(usage),
    });
  };

  let config = initialRequestConfig(body, true);
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_FALLBACK_ATTEMPTS; attempt += 1) {
    try {
      await streamOnce(config);
      return;
    } catch (err) {
      lastError = err;
      // 已向用户输出正文后绝不重试，避免重复内容。
      if (emittedAny || signal?.aborted) throw err;
      const next = nextRequestConfig(err, config, true);
      if (!next) throw err;
      config = next;
    }
  }
  throw lastError ?? new OllamaRequestError(`${SERVICE} 流式请求失败`, 'unknown');
}

export async function embed(model: string, input: string): Promise<OllamaEmbedResponse> {
  const settings = loadOllamaSettings();
  const url = buildProviderApiUrl(settings.openaiUrl, '/embeddings');
  const data = await providerJson<{ data?: unknown[] }>(
    url,
    {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ model, input }),
    },
    serviceOptions(),
  );
  const first = Array.isArray(data.data) ? data.data[0] : undefined;
  if (isRecord(first) && Array.isArray(first.embedding)) {
    const embedding = first.embedding.filter((value): value is number => typeof value === 'number');
    return { embedding };
  }
  return { embedding: [] };
}

export const openAIAdapter: ProviderAdapter = {
  listModels,
  testConnection,
  showModel,
  embed,
  chat,
  chatStream,
};
