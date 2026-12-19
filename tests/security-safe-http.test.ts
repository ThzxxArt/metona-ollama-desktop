import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as http from 'http';
import * as dns from 'dns';
import * as zlib from 'zlib';
import type { AddressInfo } from 'net';
import {
  isPrivateIp,
  validateSafeUrl,
  resolvePublicAddress,
  safeRequest,
  createPinnedLookup,
  headersToRecord,
} from '../src/main/net/safe-http.js';

describe('safe-http — IP 范围', () => {
  it.each([
    '0.0.0.0',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd00::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '0:0:0:0:0:ffff:127.0.0.1',
    '0:0:0:0:0:ffff:7f00:1',
    '::127.0.0.1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::7f00:1',
    '2001:db8::1',
    'fe80::1%eth0',
  ])('内网/保留地址: %s', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '172.15.255.255',
    '172.32.0.1',
    '2606:4700::1111',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
  ])('公网地址: %s', (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });
});

describe('safe-http — URL 校验', () => {
  it.each([
    ['ftp://example.com/x', '协议'],
    ['file:///etc/passwd', '协议'],
    ['http://user:pass@example.com/', '账号密码'],
    ['http://localhost:11434/', '本地域名'],
    ['http://localhost./', '本地域名'],
    ['http://foo.internal/', '本地域名'],
    ['http://bar.local/', '本地域名'],
    ['http://baz.home.arpa/', '本地域名'],
    ['http://127.0.0.1/', '内网'],
    ['http://[::1]/', '内网'],
    ['http://169.254.169.254/latest/meta-data', '内网'],
  ])('拒绝 %s', (url, reason) => {
    const result = validateSafeUrl(url);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain(reason);
  });

  it('放行普通公网 HTTPS URL', () => {
    const result = validateSafeUrl('https://example.com/path?q=1');
    expect(result.ok).toBe(true);
    expect(result.url?.hostname).toBe('example.com');
  });
});

describe('safe-http — 地址解析', () => {
  it('字面量内网 IP 直接拒绝', async () => {
    await expect(resolvePublicAddress('127.0.0.1')).rejects.toThrow('内网');
  });

  it('字面量公网 IP 直接返回并保留 family', async () => {
    await expect(resolvePublicAddress('8.8.8.8')).resolves.toEqual({ address: '8.8.8.8', family: 4 });
    await expect(resolvePublicAddress('2606:4700::1111')).resolves.toEqual({
      address: '2606:4700::1111',
      family: 6,
    });
  });

  it('allowPrivateHosts 只对显式可信调用方放行字面量内网地址', async () => {
    await expect(resolvePublicAddress('127.0.0.1', true)).resolves.toEqual({ address: '127.0.0.1', family: 4 });
  });

  it('域名解析：空结果、私网结果、公网结果', async () => {
    const spy = vi.spyOn(dns.promises, 'lookup');
    try {
      spy.mockResolvedValueOnce([] as never);
      await expect(resolvePublicAddress('empty.test')).rejects.toThrow('域名解析失败');

      spy.mockResolvedValueOnce([
        { address: '8.8.8.8', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ] as never);
      await expect(resolvePublicAddress('mixed.test')).rejects.toThrow('内网地址');

      spy.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }] as never);
      await expect(resolvePublicAddress('public.test')).resolves.toEqual({ address: '8.8.8.8', family: 4 });
      spy.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }] as never);
      await expect(resolvePublicAddress('public.test', true)).resolves.toEqual({ address: '8.8.8.8', family: 4 });
    } finally {
      spy.mockRestore();
    }
  });

  it('pinned lookup 同时支持 all=true 与单地址回调', () => {
    const lookup = createPinnedLookup({ address: '8.8.8.8', family: 4 }) as unknown as (
      host: string,
      options: dns.LookupOptions | ((...args: unknown[]) => void),
      callback?: (...args: unknown[]) => void,
    ) => void;
    const allCb = vi.fn();
    lookup('example.com', { all: true }, allCb);
    expect(allCb).toHaveBeenCalledWith(null, [{ address: '8.8.8.8', family: 4 }]);

    const singleCb = vi.fn();
    lookup('example.com', {}, singleCb);
    expect(singleCb).toHaveBeenCalledWith(null, '8.8.8.8', 4);

    const legacyCb = vi.fn();
    lookup('example.com', legacyCb);
    expect(legacyCb).toHaveBeenCalledWith(null, '8.8.8.8', 4);
  });

  it('非 IP 字符串不被误判为内网', () => {
    expect(isPrivateIp('example.com')).toBe(false);
  });

  it('headersToRecord 过滤 undefined', () => {
    expect(headersToRecord({ a: '1', b: undefined, c: ['x'] })).toEqual({ a: '1', c: ['x'] });
  });
});

describe('safe-http — 实际请求（本地回环仅测试用 allowPrivateHosts）', () => {
  let server: http.Server;
  let base: string;
  const seenMethods: string[] = [];
  const seenBodies: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seenMethods.push(req.method || '');
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        seenBodies.push(Buffer.concat(chunks).toString('utf-8'));
        if (req.url === '/ok') {
          res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '11' });
          res.end('hello world');
          return;
        }
        if (req.url === '/redirect') {
          res.writeHead(302, { location: '/ok' });
          res.end();
          return;
        }
        if (req.url === '/redirect-303') {
          res.writeHead(303, { location: '/ok' });
          res.end();
          return;
        }
        if (req.url === '/redirect-no-location') {
          res.writeHead(302);
          res.end();
          return;
        }
        if (req.url === '/loop') {
          res.writeHead(302, { location: '/loop' });
          res.end();
          return;
        }
        if (req.url === '/slow') {
          return;
        }
        if (req.url === '/slow-body') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.write('partial');
          return;
        }
        if (req.url === '/chunked') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.write('hello ');
          res.write('world');
          res.end();
          return;
        }
        if (req.url === '/many-chunks') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          for (let i = 0; i < 10; i++) res.write(`chunk-${i};`);
          res.end();
          return;
        }
        if (req.url === '/gzip-json') {
          const body = zlib.gzipSync(Buffer.from('{"ok":true,"query":"test"}'));
          res.writeHead(200, {
            'content-type': 'application/json',
            'content-encoding': 'gzip',
            'content-length': String(body.length),
          });
          res.end(body);
          return;
        }
        if (req.url === '/deflate-json') {
          const body = zlib.deflateSync(Buffer.from('{"ok":true}'));
          res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'deflate' });
          res.end(body);
          return;
        }
        if (req.url === '/br-json') {
          const body = zlib.brotliCompressSync(Buffer.from('{"ok":true}'));
          res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'br' });
          res.end(body);
          return;
        }
        if (req.url === '/gzip-big') {
          const body = zlib.gzipSync(Buffer.from('x'.repeat(5000)));
          res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
          res.end(body);
          return;
        }
        if (req.url === '/unknown-encoding') {
          res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'zstd' });
          res.end('data');
          return;
        }
        if (req.url === '/big-header') {
          res.writeHead(200, { 'content-length': '999999' });
          res.end('x');
          return;
        }
        res.writeHead(404);
        res.end('missing');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('默认拒绝回环地址', async () => {
    await expect(safeRequest(`${base}/ok`, { maxBytes: 100 })).rejects.toThrow('内网');
  });

  it('读取响应并按 maxBytes 截断', async () => {
    const response = await safeRequest(`${base}/ok`, { maxBytes: 100, allowPrivateHosts: true });
    expect(response.status).toBe(200);
    expect(response.body.toString()).toBe('hello world');
    expect(response.truncated).toBe(false);

    const truncated = await safeRequest(`${base}/ok`, { maxBytes: 5, allowPrivateHosts: true });
    expect(truncated.body.toString()).toBe('hello');
    expect(truncated.truncated).toBe(true);
  });

  it('onExceed=error 时拒绝超限响应', async () => {
    await expect(
      safeRequest(`${base}/chunked`, { maxBytes: 5, onExceed: 'error', allowPrivateHosts: true }),
    ).rejects.toThrow('响应超过');
  });

  it('Content-Length 超限时请求前拒绝', async () => {
    await expect(
      safeRequest(`${base}/big-header`, { maxBytes: 10, onExceed: 'error', allowPrivateHosts: true }),
    ).rejects.toThrow('页面过大');
  });

  it('手动跟随 302 重定向并返回最终 URL', async () => {
    const response = await safeRequest(`${base}/redirect`, { maxBytes: 100, allowPrivateHosts: true });
    expect(response.status).toBe(200);
    expect(response.url).toBe(`${base}/ok`);
  });

  it('303 重定向改为 GET 且丢弃 body', async () => {
    seenMethods.length = 0;
    seenBodies.length = 0;
    await safeRequest(`${base}/redirect-303`, {
      method: 'POST',
      body: 'payload',
      maxBytes: 100,
      allowPrivateHosts: true,
    });
    expect(seenMethods).toEqual(['POST', 'GET']);
    expect(seenBodies[0]).toBe('payload');
    expect(seenBodies[1]).toBe('');
  });

  it('重定向次数过多时拒绝', async () => {
    await expect(
      safeRequest(`${base}/loop`, { maxBytes: 100, maxRedirects: 3, allowPrivateHosts: true }),
    ).rejects.toThrow('重定向次数过多');
  });

  it('超时与中止都会立即 reject（含响应头后正文卡住与正文读取期间中止）', async () => {
    await expect(
      safeRequest(`${base}/slow`, { maxBytes: 100, timeoutMs: 30, allowPrivateHosts: true }),
    ).rejects.toThrow('请求超时');

    const controller = new AbortController();
    const pending = safeRequest(`${base}/slow`, {
      maxBytes: 100,
      signal: controller.signal,
      allowPrivateHosts: true,
    });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });

    await expect(
      safeRequest(`${base}/slow-body`, { maxBytes: 100, timeoutMs: 30, allowPrivateHosts: true }),
    ).rejects.toThrow('请求超时');

    const bodyController = new AbortController();
    const bodyPending = safeRequest(`${base}/slow-body`, {
      maxBytes: 100,
      signal: bodyController.signal,
      allowPrivateHosts: true,
    });
    setTimeout(() => bodyController.abort(), 20);
    await expect(bodyPending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('POST body 与 headers 透传', async () => {
    seenMethods.length = 0;
    seenBodies.length = 0;
    await safeRequest(`${base}/ok`, {
      method: 'POST',
      body: 'abc',
      headers: { 'X-Test': '1' },
      maxBytes: 100,
      allowPrivateHosts: true,
    });
    expect(seenMethods).toEqual(['POST']);
    expect(seenBodies).toEqual(['abc']);
  });

  it('Buffer body、maxBytes=0、无 Location 重定向与无效 URL', async () => {
    seenBodies.length = 0;
    await safeRequest(`${base}/ok`, {
      method: 'POST',
      body: Buffer.from('buf'),
      maxBytes: 100,
      allowPrivateHosts: true,
    });
    expect(seenBodies).toEqual(['buf']);

    const empty = await safeRequest(`${base}/ok`, { maxBytes: 0, allowPrivateHosts: true });
    expect(empty.body).toHaveLength(0);
    expect(empty.truncated).toBe(true);

    const noLocation = await safeRequest(`${base}/redirect-no-location`, {
      maxBytes: 100,
      allowPrivateHosts: true,
    });
    expect(noLocation.status).toBe(302);

    await expect(safeRequest('not a url', { maxBytes: 10 })).rejects.toThrow('URL');
  });

  it('已中止的信号在发起请求前直接拒绝', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      safeRequest(`${base}/ok`, { maxBytes: 10, signal: controller.signal, allowPrivateHosts: true }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('截断后继续到达的 data 事件被忽略，小写 method 规范化', async () => {
    const response = await safeRequest(`${base}/many-chunks`, { maxBytes: 3, allowPrivateHosts: true });
    expect(response.truncated).toBe(true);
    expect(response.body.toString()).toHaveLength(3);

    const lower = await safeRequest(`${base}/ok`, { method: 'get', maxBytes: 100, allowPrivateHosts: true });
    expect(lower.status).toBe(200);
  });

  it('跨域重定向移除 Authorization/Cookie，同源重定向保留，自定义头透传', async () => {
    const targetHeaders: http.IncomingHttpHeaders[] = [];
    const redirectorHeaders: http.IncomingHttpHeaders[] = [];
    const target = http.createServer((req, res) => {
      targetHeaders.push(req.headers);
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('cross-ok');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetPort = (target.address() as AddressInfo).port;
    const redirector = http.createServer((req, res) => {
      if (req.url === '/cross') {
        res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/target` });
        res.end();
        return;
      }
      if (req.url === '/same') {
        res.writeHead(302, { location: '/ok' });
        res.end();
        return;
      }
      if (req.url === '/ok') {
        redirectorHeaders.push(req.headers);
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('same-ok');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, '127.0.0.1', resolve));
    const redirectorBase = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;
    try {
      const cross = await safeRequest(`${redirectorBase}/cross`, {
        headers: { Authorization: 'Bearer secret', Cookie: 'sid=1', 'X-Custom': 'keep' },
        maxBytes: 100,
        allowPrivateHosts: true,
      });
      expect(cross.body.toString()).toBe('cross-ok');
      expect(targetHeaders[0].authorization).toBeUndefined();
      expect(targetHeaders[0].cookie).toBeUndefined();
      expect(targetHeaders[0]['x-custom']).toBe('keep');

      const same = await safeRequest(`${redirectorBase}/same`, {
        headers: { Authorization: 'Bearer secret', Cookie: 'sid=1' },
        maxBytes: 100,
        allowPrivateHosts: true,
      });
      expect(same.body.toString()).toBe('same-ok');
      expect(redirectorHeaders[0].authorization).toBe('Bearer secret');
      expect(redirectorHeaders[0].cookie).toBe('sid=1');
    } finally {
      await new Promise<void>((resolve) => redirector.close(() => resolve()));
      await new Promise<void>((resolve) => target.close(() => resolve()));
    }
  });

  it('自动解压 gzip/deflate/br 并移除压缩头', async () => {
    for (const [path, expected] of [
      ['/gzip-json', '{"ok":true,"query":"test"}'],
      ['/deflate-json', '{"ok":true}'],
      ['/br-json', '{"ok":true}'],
    ] as const) {
      const response = await safeRequest(`${base}${path}`, { maxBytes: 1024, allowPrivateHosts: true });
      expect(response.body.toString()).toBe(expected);
      expect(response.headers['content-encoding']).toBeUndefined();
      expect(response.headers['content-length']).toBeUndefined();
      expect(() => JSON.parse(response.body.toString())).not.toThrow();
    }
  });

  it('解压后大小上限仍生效，未知编码拒绝', async () => {
    await expect(
      safeRequest(`${base}/gzip-big`, { maxBytes: 100, onExceed: 'error', allowPrivateHosts: true }),
    ).rejects.toThrow('响应超过');

    await expect(safeRequest(`${base}/unknown-encoding`, { maxBytes: 100, allowPrivateHosts: true })).rejects.toThrow(
      '不支持的 Content-Encoding',
    );
  });
});
