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
import {
  inferProviderCapabilities,
  normalizeMessages,
  toAnthropicMessages,
  toAnthropicTools,
  toOpenAIMessages,
} from '../src/main/llm/shared.js';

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

describe('OpenAI 兼容适配器', () => {
  it('列出模型并携带 Bearer Key', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'gpt-4o' }, { id: 'text-embedding-3-small' }, {}] }));
    await expect(openai.listModels()).resolves.toEqual({
      models: [{ name: 'gpt-4o' }, { name: 'text-embedding-3-small' }],
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/models');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    expect((init.headers as Record<string, string>)['x-opencode-session']).toMatch(/^[0-9a-f-]{36}$/);
    expect((init.headers as Record<string, string>)['User-Agent']).toBe('Metona-Ollama-Desktop');
  });

  it('测试连接成功与鉴权失败', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'gpt-4o' }] }));
    await expect(openai.testConnection()).resolves.toMatchObject({
      ok: true,
      provider: 'openai',
      modelCount: 1,
    });

    fetchMock.mockResolvedValueOnce(new Response('bad key', { status: 401 }));
    await expect(openai.testConnection()).resolves.toMatchObject({
      ok: false,
      provider: 'openai',
      errorKind: 'auth',
    });
  });

  it('模型能力推断与上下文展示不伪造用户设置', async () => {
    const info = await openai.showModel('gpt-4o');
    expect(info).toMatchObject({
      capabilities: expect.arrayContaining(['completion', 'tools', 'vision', 'thinking']),
      model_info: {},
    });
    expect(info.model_info?.['provider.context_length']).toBeUndefined();
  });

  it('服务端返回真实 context_length 时展示该值', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        data: [
          { id: 'gpt-4o', context_length: 128000 },
          { id: 'gpt-window', context_window: 64000 },
          { id: 'no-context' },
        ],
      }),
    );
    await expect(openai.listModels()).resolves.toEqual({
      models: [{ name: 'gpt-4o' }, { name: 'gpt-window' }, { name: 'no-context' }],
    });
    expect((await openai.showModel('gpt-4o')).model_info).toEqual({ 'provider.context_length': 128000 });
    expect((await openai.showModel('gpt-window')).model_info).toEqual({ 'provider.context_length': 64000 });
    expect((await openai.showModel('no-context')).model_info).toEqual({});
  });

  it('非流式聊天转换工具调用与用量', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        model: 'gpt-4o',
        choices: [
          {
            message: {
              content: '好的',
              reasoning_content: '先思考',
              tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 2 } },
      }),
    );

    const result = await openai.chat({
      model: 'gpt-4o',
      session_id: 'session-123',
      system: 'sys',
      messages: [
        { role: 'user', content: '看文件' },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.txt' } } }],
        },
        { role: 'tool', content: '内容', tool_name: 'read_file' },
      ],
      tools: [
        {
          type: 'function',
          function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } },
        },
      ],
    });

    expect(result).toMatchObject({
      model: 'gpt-4o',
      done: true,
      done_reason: 'tool_calls',
      eval_count: 5,
      prompt_eval_count: 10,
      prompt_eval_cached_count: 2,
      message: {
        content: '好的',
        thinking: '先思考',
        tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: { path: 'a.txt' } } }],
      },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-opencode-session']).toBe('session-123');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.model).toBe('gpt-4o');
    expect(body.max_tokens).toBe(4096);
    expect(body.tools).toHaveLength(1);
    expect((body.messages as Array<Record<string, unknown>>)[0]).toMatchObject({
      role: 'system',
      content: 'sys',
    });
  });

  it('流式聊天合并文本、思考、工具参数与用量', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":"想"}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.txt\\"}"}}]}}]}\n\n',
        'data: {"choices":[{"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":8,"completion_tokens":4}}\n\n',
        'data: [DONE]\n\n',
      ]),
    );

    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );

    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.content === '你')).toBe(true);
    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.thinking === '想')).toBe(true);
    const final = chunks[chunks.length - 1];
    expect(final).toMatchObject({
      done: true,
      done_reason: 'tool_calls',
      eval_count: 4,
      prompt_eval_count: 8,
      message: {
        tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: { path: 'a.txt' } } }],
      },
    });
  });

  it('服务端要求 max_completion_tokens 时自动回退，不依赖模型名', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            message:
              "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ),
    );
    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    await openai.chat({
      model: 'any-reasoning-model',
      think: 'max',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    const second = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    expect(first.max_tokens).toBe(4096);
    expect(first.max_completion_tokens).toBeUndefined();
    expect(second.max_completion_tokens).toBe(4096);
    expect(second.max_tokens).toBeUndefined();
    expect(second.reasoning_effort).toBe('max');
  });

  it('流式请求同样自动回退 max_completion_tokens', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'max_tokens is not supported' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );
    fetchMock.mockResolvedValueOnce(
      sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']),
    );
    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream(
      { model: 'any-reasoning-model', think: 'max', messages: [{ role: 'user', content: 'hi' }] },
      (chunk) => chunks.push(chunk as unknown as Record<string, unknown>),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.content === 'ok')).toBe(true);
  });

  it('OpenCode / DeepSeek 的 max 档位原样传递', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    await openai.chat({
      model: 'deepseek-v4.1-flash',
      think: 'max',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.max_tokens).toBe(4096);
    expect(body.reasoning_effort).toBe('max');
  });

  it('embeddings 解析', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ embedding: [1, 2, 3] }] }));
    await expect(openai.embed('text-embedding-3-small', 'hi')).resolves.toEqual({
      embedding: [1, 2, 3],
    });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe('https://api.openai.com/v1/embeddings');
  });
});

describe('Anthropic 兼容适配器', () => {
  it('列出模型并携带 Anthropic 头', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'claude-sonnet-4-5' }] }));
    await expect(anthropic.listModels()).resolves.toEqual({ models: [{ name: 'claude-sonnet-4-5' }] });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/models');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'x-api-key': 'sk-test',
      'anthropic-version': '2023-06-01',
    });
  });

  it('测试连接与能力推断', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'claude-sonnet-4-5' }] }));
    await expect(anthropic.testConnection()).resolves.toMatchObject({
      ok: true,
      provider: 'anthropic',
      modelCount: 1,
    });
    await expect(anthropic.showModel('claude-sonnet-4-5')).resolves.toMatchObject({
      capabilities: expect.arrayContaining(['completion', 'tools', 'vision', 'thinking']),
    });
  });

  it('非流式聊天转换 system、工具与 thinking', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        model: 'claude-sonnet-4-5',
        content: [
          { type: 'thinking', thinking: '推理' },
          { type: 'text', text: '答案' },
          { type: 'tool_use', id: 'tool_1', name: 'read_file', input: { path: 'a.txt' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 9, output_tokens: 6, cache_read_input_tokens: 2 },
      }),
    );

    const result = await anthropic.chat({
      model: 'claude-sonnet-4-5',
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [
        {
          type: 'function',
          function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } },
        },
      ],
    });

    expect(result).toMatchObject({
      done: true,
      done_reason: 'tool_calls',
      eval_count: 6,
      prompt_eval_count: 9,
      prompt_eval_cached_count: 2,
      message: {
        content: '答案',
        thinking: '推理',
        tool_calls: [{ id: 'tool_1', function: { name: 'read_file', arguments: { path: 'a.txt' } } }],
      },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.system).toBe('sys');
    expect(body.max_tokens).toBe(4096);
    expect(body.tools).toEqual([
      { name: 'read_file', description: 'read', input_schema: { type: 'object', properties: {} } },
    ]);
  });

  it('thinking 模型按档位设置 budget_tokens', async () => {
    hoisted.settings.provider = 'anthropic';
    hoisted.settings.maxOutputTokens = 16384;
    fetchMock.mockResolvedValueOnce(jsonResponse({ content: [], stop_reason: 'end_turn' }));
    await anthropic.chat({
      model: 'arbitrary-third-party-model',
      think: 'max',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.max_tokens).toBe(16384);
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 });
  });

  it('流式聊天解析 text/thinking/tool_use 与用量', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_read_input_tokens":3}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"想"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"t1","name":"read_file","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.txt\\"}"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );

    const chunks: Array<Record<string, unknown>> = [];
    await anthropic.chatStream({ model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );

    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.content === '你好')).toBe(true);
    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.thinking === '想')).toBe(true);
    expect(chunks[chunks.length - 1]).toMatchObject({
      done: true,
      done_reason: 'tool_calls',
      eval_count: 7,
      prompt_eval_count: 12,
      prompt_eval_cached_count: 3,
      message: {
        tool_calls: [{ id: 't1', function: { name: 'read_file', arguments: { path: 'a.txt' } } }],
      },
    });
  });

  it('embeddings 明确回退', async () => {
    hoisted.settings.provider = 'anthropic';
    await expect(anthropic.embed('claude', 'hi')).rejects.toThrow('不提供 embeddings');
  });
});

describe('OpenAI 边界分支', () => {
  it('非数组模型列表、空 choices、null content 与 length 停止原因', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: 'bad' }));
    await expect(openai.listModels()).resolves.toEqual({ models: [] });

    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [] }));
    await expect(openai.chat({ model: 'm', messages: [] })).resolves.toMatchObject({
      message: { content: '' },
      done_reason: 'stop',
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        choices: [{ message: { content: null, reasoning: 'r' }, finish_reason: 'length' }],
      }),
    );
    await expect(openai.chat({ model: 'm', messages: [] })).resolves.toMatchObject({
      message: { content: '', thinking: 'r' },
      done_reason: 'length',
    });
  });

  it('embedding 非数组与缺少 embedding 时返回空向量', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: 'bad' }));
    await expect(openai.embed('m', 'x')).resolves.toEqual({ embedding: [] });
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ embedding: 'bad' }] }));
    await expect(openai.embed('m', 'x')).resolves.toEqual({ embedding: [] });
  });

  it('已中止的 signal 不发起流式请求', async () => {
    const controller = new AbortController();
    controller.abort();
    await openai.chatStream({ model: 'm', messages: [] }, () => {}, controller.signal);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('流式无效行、非对象数据与错误事件', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: not-json\n\n',
        'data: 123\n\n',
        'data: {"choices":[null,{"delta":null,"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning":"r","tool_calls":[null,{"function":null},{"index":1,"function":{"name":""}}]}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    );
    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'm', messages: [] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );
    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.thinking === 'r')).toBe(true);

    fetchMock.mockResolvedValueOnce(sseResponse(['data: {"error":{"message":"boom"}}\n\n']));
    await expect(openai.chatStream({ model: 'm', messages: [] }, () => {})).rejects.toThrow('boom');
  });
});

describe('Anthropic 边界分支', () => {
  it('非数组模型列表、空 content、max_tokens 停止原因与错误响应', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: 'bad' }));
    await expect(anthropic.listModels()).resolves.toEqual({ models: [] });

    fetchMock.mockResolvedValueOnce(jsonResponse({ content: [], stop_reason: 'max_tokens' }));
    await expect(anthropic.chat({ model: 'm', messages: [] })).resolves.toMatchObject({
      message: { content: '' },
      done_reason: 'length',
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: 'anthropic boom' } }));
    await expect(anthropic.chat({ model: 'm', messages: [] })).rejects.toThrow('anthropic boom');
  });

  it('流式错误事件、无效行与非 message_stop 结束', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: not-json\n\n',
        'data: 123\n\n',
        'event: error\ndata: {"type":"error","error":{"message":"stream boom"}}\n\n',
      ]),
    );
    await expect(anthropic.chatStream({ model: 'm', messages: [] }, () => {})).rejects.toThrow('stream boom');

    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: {"type":"message_start","message":{}}\n\n',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":null}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":""}}\n\n',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n',
        'data: {"type":"message_delta","delta":null}\n\n',
      ]),
    );
    const chunks: Array<Record<string, unknown>> = [];
    await anthropic.chatStream({ model: 'm', messages: [] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );
    expect(chunks[chunks.length - 1]).toMatchObject({ done: true, done_reason: 'stop' });
  });
});

describe('协议消息转换', () => {
  it('OpenAI 补齐 tool_call_id 并转换图片', () => {
    const converted = toOpenAIMessages(
      normalizeMessages([
        { role: 'system', content: 'sys' },
        { role: 'user', content: '看图', images: ['/9j/abc'] },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.txt' } } }],
        },
        { role: 'tool', content: '结果', tool_name: 'read_file' },
      ]),
    );

    expect(converted[0]).toEqual({ role: 'system', content: 'sys' });
    expect(converted[1].content).toEqual([
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/abc' } },
    ]);
    expect(converted[2].tool_calls?.[0].id).toBe(converted[3].tool_call_id);
  });

  it('Anthropic 转换 system、图片、tool_use 与 tool_result', () => {
    const converted = toAnthropicMessages(
      normalizeMessages([
        { role: 'system', content: 'sys' },
        { role: 'user', content: '看图', images: ['iVBORabc'] },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.txt' } } }],
        },
        { role: 'tool', content: '结果', tool_name: 'read_file' },
      ]),
    );

    expect(converted.system).toBe('sys');
    expect(converted.messages[0].content[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'iVBORabc' },
    });
    const toolUse = converted.messages[1].content[0];
    expect(toolUse).toMatchObject({ type: 'tool_use', name: 'read_file', input: { path: 'a.txt' } });
    expect(converted.messages[2].content[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: toolUse.type === 'tool_use' ? toolUse.id : '',
    });
  });

  it('工具定义与能力推断', () => {
    expect(
      toAnthropicTools([
        {
          type: 'function',
          function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } },
        },
      ]),
    ).toEqual([{ name: 'read_file', description: 'read', input_schema: { type: 'object', properties: {} } }]);
    expect(inferProviderCapabilities('gpt-4o')).toEqual(['completion', 'tools', 'vision', 'thinking']);
    expect(inferProviderCapabilities('o3-mini')).toEqual(['completion', 'tools', 'vision', 'thinking']);
    expect(inferProviderCapabilities('unknown-model')).toEqual(['completion', 'tools', 'vision', 'thinking']);
  });
});

describe('OpenAI response_format 与回退', () => {
  const schema = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  };

  it('json_schema / json_object / json 字符串映射为 response_format', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: '{"answer":"ok"}' } }] }));
    await openai.chat({ model: 'm', messages: [], format: schema });
    let body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'metona_schema', schema, strict: false },
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: '{}' } }] }));
    await openai.chat({ model: 'm', messages: [], format: { type: 'json_object' } });
    body = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: 'json_object' });

    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: '{}' } }] }));
    await openai.chat({ model: 'm', messages: [], format: 'json' });
    body = JSON.parse(String((fetchMock.mock.calls[2] as [string, RequestInit])[1].body)) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('仅服务端明确拒绝 response_format 时按三级回退', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'response_format json_schema is not supported' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: '{"answer":"ok"}' } }] }));

    const result = await openai.chat({ model: 'm', messages: [], format: schema });
    expect(result.message?.content).toBe('{"answer":"ok"}');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const bodies = fetchMock.mock.calls.map(
      (call) => JSON.parse(String((call as [string, RequestInit])[1].body)) as Record<string, unknown>,
    );
    expect((bodies[0].response_format as Record<string, unknown>).type).toBe('json_schema');
    expect((bodies[1].response_format as Record<string, unknown>).type).toBe('json_object');
    expect(bodies[2]).not.toHaveProperty('response_format');
  });

  it('其他 400 不触发 response_format 回退', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'model not found' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(openai.chat({ model: 'm', messages: [], format: schema })).rejects.toThrow('model not found');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('流式已发送内容后仍按服务端错误结束，不重复请求', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"部分"}}]}\n\n',
        'data: {"error":{"message":"stream failed"}}\n\n',
      ]),
    );
    const chunks: Array<Record<string, unknown>> = [];
    await expect(
      openai.chatStream({ model: 'm', messages: [], format: schema }, (chunk) =>
        chunks.push(chunk as unknown as Record<string, unknown>),
      ),
    ).rejects.toThrow('stream failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(chunks).toHaveLength(1);
  });

  it('流式 response_format 在输出前按三级回退，正文只输出一次', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'response_format json_schema is not supported' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        sseResponse(['data: {"choices":[{"delta":{"content":"{\\"answer\\":\\"ok\\"}"}}]}\n\n', 'data: [DONE]\n\n']),
      );

    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'm', messages: [], format: schema }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const bodies = fetchMock.mock.calls.map(
      (call) => JSON.parse(String((call as [string, RequestInit])[1].body)) as Record<string, unknown>,
    );
    expect((bodies[0].response_format as Record<string, unknown>).type).toBe('json_schema');
    expect((bodies[1].response_format as Record<string, unknown>).type).toBe('json_object');
    expect(bodies[2]).not.toHaveProperty('response_format');
    expect(
      chunks.filter((chunk) => (chunk.message as Record<string, unknown>)?.content === '{"answer":"ok"}'),
    ).toHaveLength(1);
  });
});

describe('OpenAI reasoning_effort 回退', () => {
  it('max 原样发送', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));
    await openai.chat({ model: 'm', think: 'max', messages: [] });
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    expect(body.reasoning_effort).toBe('max');
  });

  it('仅明确拒绝 reasoning_effort 时重试一次且不改成 high', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'reasoning_effort max is not supported' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );
    fetchMock.mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: 'ok' } }] }));

    const result = await openai.chat({ model: 'm', think: 'max', messages: [] });
    expect(result.message?.content).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    const second = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    expect(first.reasoning_effort).toBe('max');
    expect(second).not.toHaveProperty('reasoning_effort');
    expect(second.reasoning_effort).not.toBe('high');
  });

  it('其他 400 不丢弃 reasoning_effort，也不重试', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: 'bad request' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(openai.chat({ model: 'm', think: 'max', messages: [] })).rejects.toThrow('bad request');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('流式同样仅在明确拒绝时移除 reasoning_effort', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'reasoning_effort is not supported' } }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']));
    const chunks: Array<Record<string, unknown>> = [];
    await openai.chatStream({ model: 'm', think: 'max', messages: [] }, (chunk) =>
      chunks.push(chunk as unknown as Record<string, unknown>),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    const second = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    expect(first.reasoning_effort).toBe('max');
    expect(second).not.toHaveProperty('reasoning_effort');
    expect(chunks.some((chunk) => (chunk.message as Record<string, unknown>)?.content === 'ok')).toBe(true);
  });
});

describe('Anthropic 结构化输出', () => {
  const schema = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  };

  it('无业务 tools 时强制内部工具并解析 input 为 JSON content', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        model: 'claude',
        content: [
          { type: 'text', text: '忽略这段文字' },
          {
            type: 'tool_use',
            id: 'toolu_struct',
            name: '__metona_structured_output',
            input: { answer: 'ok' },
          },
        ],
        stop_reason: 'tool_use',
      }),
    );

    const result = await anthropic.chat({
      model: 'claude',
      messages: [{ role: 'user', content: 'hi' }],
      format: schema,
    });
    expect(result).toMatchObject({ done: true, done_reason: 'stop', message: { content: '{"answer":"ok"}' } });
    expect(result.message?.tool_calls).toBeUndefined();

    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    expect(body.tools).toEqual([
      {
        name: '__metona_structured_output',
        description: 'Return the structured result. Do not output anything else.',
        input_schema: schema,
      },
    ]);
    expect(body.tool_choice).toEqual({ type: 'tool', name: '__metona_structured_output' });
  });

  it('有业务 tools 时退回提示词约束，不覆盖工具选择', async () => {
    hoisted.settings.provider = 'anthropic';
    const businessTools = [
      {
        type: 'function',
        function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } },
      },
    ];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        content: [{ type: 'text', text: '{"answer":"ok"}' }],
        stop_reason: 'end_turn',
      }),
    );

    await anthropic.chat({
      model: 'claude',
      messages: [{ role: 'user', content: 'hi' }],
      tools: businessTools,
      format: schema,
    });
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as Record<
      string,
      unknown
    >;
    expect(body.tools).toEqual([
      { name: 'read_file', description: 'read', input_schema: { type: 'object', properties: {} } },
    ]);
    expect(body).not.toHaveProperty('tool_choice');
    expect(String(body.system)).toContain('[结构化输出要求]');
    expect(String(body.system)).toContain(JSON.stringify(schema));
  });

  it('流式累积 input_json_delta 并在 message_stop 输出 JSON content', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_struct","name":"__metona_structured_output","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"answer\\":"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"\\"ok\\"}"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );

    const chunks: Array<Record<string, unknown>> = [];
    await anthropic.chatStream(
      { model: 'claude', messages: [{ role: 'user', content: 'hi' }], format: schema },
      (chunk) => chunks.push(chunk as unknown as Record<string, unknown>),
    );

    expect(chunks.every((chunk) => (chunk.message as Record<string, unknown>)?.tool_calls === undefined)).toBe(true);
    expect(chunks[chunks.length - 1]).toMatchObject({
      done: true,
      done_reason: 'stop',
      eval_count: 4,
      prompt_eval_count: 10,
      message: { content: '{"answer":"ok"}' },
    });
  });

  it('流式结构化 JSON 解析失败时回退文本内容', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(
      sseResponse([
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_bad","name":"__metona_structured_output","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{bad"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"回退文本"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );

    const chunks: Array<Record<string, unknown>> = [];
    await anthropic.chatStream(
      { model: 'claude', messages: [{ role: 'user', content: 'hi' }], format: schema },
      (chunk) => chunks.push(chunk as unknown as Record<string, unknown>),
    );
    expect(chunks[chunks.length - 1]).toMatchObject({
      done: true,
      done_reason: 'stop',
      message: { content: '回退文本' },
    });
  });
});

describe('Anthropic 认证头三种模式', () => {
  it.each(['x-api-key', 'bearer', 'both'] as const)('%s 模式按设置发送', async (mode) => {
    hoisted.settings.provider = 'anthropic';
    hoisted.settings.anthropicAuthMode = mode;
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [] }));
    await anthropic.listModels();
    const headers = (fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>;
    expect(headers['anthropic-version']).toBe('2023-06-01');
    if (mode === 'x-api-key') {
      expect(headers['x-api-key']).toBe('sk-test');
      expect(headers.Authorization).toBeUndefined();
    } else if (mode === 'bearer') {
      expect(headers['x-api-key']).toBeUndefined();
      expect(headers.Authorization).toBe('Bearer sk-test');
    } else {
      expect(headers['x-api-key']).toBe('sk-test');
      expect(headers.Authorization).toBe('Bearer sk-test');
    }
  });
});

describe('Anthropic 上下文展示', () => {
  it('不把用户设置伪造成模型上下文长度', async () => {
    hoisted.settings.provider = 'anthropic';
    const info = await anthropic.showModel('claude');
    expect(info.model_info).toEqual({});
    expect(info.model_info?.['provider.context_length']).toBeUndefined();
  });

  it('服务端返回真实 context_length 时展示该值', async () => {
    hoisted.settings.provider = 'anthropic';
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: [{ id: 'claude-ctx', context_length: 200000 }] }));
    await anthropic.listModels();
    expect((await anthropic.showModel('claude-ctx')).model_info).toEqual({
      'provider.context_length': 200000,
    });
  });
});
