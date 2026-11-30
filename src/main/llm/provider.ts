/**
 * 第三方 LLM Provider 适配器接口。
 *
 * client.ts 只负责按设置选择适配器；OpenAI / Anthropic 适配器共享
 * shared.ts 的消息转换，并各自负责协议字段、流式解析与回退。
 */

import type {
  LlmProvider,
  OllamaChatRequestBody,
  OllamaEmbedResponse,
  OllamaModelsResponse,
  OllamaShowResponse,
  OllamaStreamChunk,
  OllamaTestResult,
} from '../../shared/contracts/ollama.js';

export type ThirdPartyProvider = Exclude<LlmProvider, 'ollama'>;

export interface ProviderAdapter {
  listModels(): Promise<OllamaModelsResponse>;
  testConnection(): Promise<OllamaTestResult>;
  showModel(model: string): Promise<OllamaShowResponse>;
  embed(model: string, input: string): Promise<OllamaEmbedResponse>;
  chat(body: OllamaChatRequestBody, signal?: AbortSignal): Promise<OllamaStreamChunk>;
  chatStream(
    body: OllamaChatRequestBody,
    onChunk: (chunk: OllamaStreamChunk) => void,
    signal?: AbortSignal,
  ): Promise<void>;
}

/** 适配器按 provider 注册；未注册的 provider（ollama）由 client 走原生 NDJSON。 */
export type ProviderAdapterRegistry = Record<ThirdPartyProvider, ProviderAdapter>;
