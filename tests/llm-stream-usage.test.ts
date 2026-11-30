import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  settings: {
    provider: 'openai' as 'openai' | 'anthropic' | 'ollama',
    openaiUrl: 'https://api.openai.com',
    anthropicUrl: 'https://api.anthropic.com',
    anthropicAuthMode: 'x-api-key' as 'x-api-key' | 'bearer' | 'both',
    contextLength: 131072,
    maxOutputTokens: 4096,
    requestTimeoutMs: 900_000,
  },
  key: 'sk-test' as string | null,
}));

vi.mock('../src/main/ollama/config.js', () => ({
  loadOllamaSettings: () => hoisted.settings,
}));
vi.mock('../src/main/ollama/secret-store.js', () => ({
  getOllamaSecretStore: () => ({ get: () => hoisted.key }),
}));

import * as openai from '../src/main/llm/openai.js';
import * as anthropic from '../src/main/llm/anthropic.js';

const fetchMock = vi.fn();

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function requestBody(index: number): Record<string, unknown> {
  const call = fetchMock.mock.calls[index] as [string, RequestInit];
  return JSON.parse(String(call[1].body)) as Record<string, unknown>;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  hoisted.key = 'sk-test';
  hoisted.settings = {
    provider: 'openai',
    openaiUrl: 'https://api.openai.com',
    anthropicUrl: 'https://api.anthropic.com',
    anthropicAuthMode: 'x-api-key',
    contextLength: 131072,
    maxOutputTokens: 4096,
    requestTimeoutMs: 900_000,
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAI 流式 usage', () => {
  it('发送 stream_options.include_usage 并解析独立 usage chunk', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7,"prompt_tokens_details":{"cached_tokens":3}}}\n\n',
        'data: [DONE]\n\n',
      ]),
    );

    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );

    expect(requestBody(0).stream_options).toEqual({ include_usage: true });
    expect(chunks.filter((chunk) => chunk.done === true)).toHaveLength(1);
    expect(
      chunks
        .filter((chunk) => (chunk.message as Record<string, unknown>)?.content)
        .map((chunk) => (chunk.message as Record<string, unknown>).content),
    ).toEqual(['你', '好']);
    expect(chunks[chunks.length - 1]).toMatchObject({
      done: true,
      done_reason: 'stop',
      eval_count: 7,
      prompt_eval_count: 11,
      prompt_eval_cached_count: 3,
    });
  });

  it('服务端明确拒绝 stream_options 时回退且正文不受影响', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'stream_options is not supported' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"choices":[{"delta":{"content":"正文"}}]}\n\n',
          'data: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\n',
          'data: [DONE]\n\n',
        ]),
      );

    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestBody(0).stream_options).toEqual({ include_usage: true });
    expect(requestBody(1)).not.toHaveProperty('stream_options');
    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.content === '正文')).toBe(true);
    expect(chunks[chunks.length - 1]).toMatchObject({ eval_count: 1, prompt_eval_count: 2, done: true });
  });

  it('服务端完全不返回 usage 时最终 chunk 不伪造计数', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"无用量"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    );
    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'm', messages: [] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );
    const final = chunks[chunks.length - 1];
    expect(final).toMatchObject({ done: true, done_reason: 'stop' });
    expect(final).not.toHaveProperty('eval_count');
    expect(final).not.toHaveProperty('prompt_eval_count');
    expect(final).not.toHaveProperty('prompt_eval_cached_count');
  });

  it('422 明确提及 include_usage 时也回退', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'include_usage parameter is invalid' } }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']));

    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'm', messages: [] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requestBody(1)).not.toHaveProperty('stream_options');
    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.content === 'ok')).toBe(true);
  });
});

describe('Anthropic 流式 usage', () => {
  it('合并 message_start 输入 token、缓存 token 与 message_delta 输出 token', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":13,"cache_read_input_tokens":5}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"答案"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );

    const chunks: Array<Record<string, unknown>> = [];
    await anthropic.chatStream({ model: 'claude', messages: [{ role: 'user', content: 'hi' }] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );

    expect(chunks.filter((chunk) => chunk.done === true)).toHaveLength(1);
    expect(chunks[chunks.length - 1]).toMatchObject({
      done: true,
      done_reason: 'end_turn',
      eval_count: 9,
      prompt_eval_count: 13,
      prompt_eval_cached_count: 5,
    });
  });

  it('缺少 usage 时不伪造计数', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );
    const chunks: Array<Record<string, unknown>> = [];
    await anthropic.chatStream({ model: 'claude', messages: [] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );
    const final = chunks[chunks.length - 1];
    expect(final).toMatchObject({ done: true });
    expect(final).not.toHaveProperty('eval_count');
    expect(final).not.toHaveProperty('prompt_eval_count');
  });
});
