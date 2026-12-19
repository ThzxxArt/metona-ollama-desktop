/**
 * Safe HTTP — 工具网络请求的统一安全传输层。
 *
 * 解决旧实现的三类 SSRF 绕过：
 * 1. fetch 自动跟随 3xx，重定向目标不再经过校验；
 * 2. 预检解析的 DNS 与实际连接解析结果可能不同（DNS rebinding）；
 * 3. IPv4-mapped IPv6 / CGNAT / 保留地址未覆盖。
 *
 * 实现方式：node:http/https + 自定义 lookup 把本次连接 pin 到已校验的公网 IP，
 * 手动处理重定向，每一跳重新校验 URL 与目标地址。
 */

import * as http from 'http';
import * as https from 'https';
import * as dns from 'dns';
import * as net from 'net';
import * as zlib from 'zlib';

export interface SafeRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  /** 0 或未设置 = 不设整体超时；仍受调用方 Agent watchdog 约束 */
  timeoutMs?: number;
  maxBytes: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  /** 超出 maxBytes 时：truncate 返回已有内容并标记 truncated；error 直接抛错 */
  onExceed?: 'truncate' | 'error';
  /**
   * 仅用于用户显式配置的可信内网服务（例如自建 SearXNG）。
   * 工具抓取用户提供的 URL 时绝不能开启。
   */
  allowPrivateHosts?: boolean;
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string | string[]>;
  url: string;
  body: Buffer;
  truncated: boolean;
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'];

const IPV4_RANGES: Array<[number, number]> = [
  [ipv4ToInt('0.0.0.0'), 8],
  [ipv4ToInt('10.0.0.0'), 8],
  [ipv4ToInt('100.64.0.0'), 10],
  [ipv4ToInt('127.0.0.0'), 8],
  [ipv4ToInt('169.254.0.0'), 16],
  [ipv4ToInt('172.16.0.0'), 12],
  [ipv4ToInt('192.0.0.0'), 24],
  [ipv4ToInt('192.0.2.0'), 24],
  [ipv4ToInt('192.168.0.0'), 16],
  [ipv4ToInt('198.18.0.0'), 15],
  [ipv4ToInt('198.51.100.0'), 24],
  [ipv4ToInt('203.0.113.0'), 24],
  [ipv4ToInt('224.0.0.0'), 4],
  [ipv4ToInt('240.0.0.0'), 4],
];

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => ((acc << 8) + (Number.parseInt(part, 10) & 0xff)) >>> 0, 0);
}

function inIpv4Range(ip: string, base: number, prefix: number): boolean {
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4ToInt(ip) & mask) >>> 0 === (base & mask) >>> 0;
}

function normalizeIpv6(ip: string): string {
  return ip.toLowerCase().replace(/^\[|\]$/g, '');
}

/** 解析 IPv6 为 8 个 16 位分组（支持 :: 压缩、尾部点分 IPv4、展开形式）。 */
function parseIpv6Groups(ip: string): number[] | null {
  let normalized = ip;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon < 0) return null;
    const tail = normalized.slice(lastColon + 1);
    if (!net.isIPv4(tail)) return null;
    const parts = tail.split('.').map((part) => Number.parseInt(part, 10));
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && left.length !== 8) return null;
  if (left.length + right.length > 8) return null;
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  const groups = [...left, ...Array<string>(fill).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const nums = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return nums.every(Number.isInteger) ? nums : null;
}

function ipv4FromGroups(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/** 判断 IP 是否为环回/内网/链路本地/CGNAT/保留/组播地址。 */
export function isPrivateIp(ip: string): boolean {
  const normalized = normalizeIpv6(ip);
  if (net.isIPv4(normalized)) {
    return IPV4_RANGES.some(([base, prefix]) => inIpv4Range(normalized, base, prefix));
  }

  if (net.isIPv6(normalized) || (normalized.includes('%') && net.isIPv6(normalized.split('%')[0]))) {
    // 带 zone id（如 fe80::1%eth0）属于本地接口作用域，一律视为内网。
    if (normalized.includes('%')) return true;
    const groups = parseIpv6Groups(normalized);
    if (!groups) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true; // ::/96
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isPrivateIp(ipv4FromGroups(g6, g7)); // IPv4-mapped ::ffff:0:0/96
    }
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      return isPrivateIp(ipv4FromGroups(g6, g7)); // IPv4-translated
    }
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isPrivateIp(ipv4FromGroups(g6, g7)); // NAT64 64:ff9b::/96
    }
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true; // NAT64 local-use 64:ff9b:1::/48
    if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
    return false;
  }
  return false;
}

function stripIpv6Brackets(host: string): string {
  return host.replace(/^\[|\]$/g, '');
}

/** URL 基础校验：协议、账号密码、localhost/本地域名。 */
export function validateSafeUrl(
  rawUrl: string,
  allowPrivateHosts = false,
): { ok: boolean; url?: URL; reason?: string } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: `无效 URL: ${rawUrl.slice(0, 200)}` };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `不允许的协议: ${url.protocol}` };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'URL 不允许内嵌账号密码' };
  }
  const host = stripIpv6Brackets(url.hostname.toLowerCase()).replace(/\.+$/, '');
  if (!allowPrivateHosts) {
    if (host === 'localhost' || PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
      return { ok: false, reason: `禁止访问本机/本地域名: ${host}` };
    }
    if (net.isIP(host) && isPrivateIp(host)) {
      return { ok: false, reason: `禁止访问内网/环回地址: ${host}` };
    }
  }
  return { ok: true, url };
}

/**
 * 解析域名并返回一个可 pin 的公网地址。
 * 任一解析结果为私网地址即拒绝（防止多 A 记录里混入内网）。
 */
export async function resolvePublicAddress(host: string, allowPrivateHosts = false): Promise<ResolvedAddress> {
  const literalFamily = net.isIP(host);
  if (literalFamily) {
    if (!allowPrivateHosts && isPrivateIp(host)) {
      throw new Error(`禁止访问内网/环回地址: ${host}`);
    }
    return { address: host, family: literalFamily as 4 | 6 };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`域名解析失败: ${host}`);
  }
  if (!records.length) throw new Error(`域名解析失败: ${host}`);
  if (!allowPrivateHosts) {
    for (const record of records) {
      if (isPrivateIp(record.address)) {
        throw new Error(`域名 ${host} 解析到内网地址 ${record.address}`);
      }
    }
  }
  const first = records[0];
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

/** 把本次连接固定到已校验的地址，避免 DNS rebinding。 */
export function createPinnedLookup(resolved: ResolvedAddress): net.LookupFunction {
  return ((_hostname: string, options: dns.LookupOptions, callback: LookupCallback) => {
    const cb = typeof options === 'function' ? (options as unknown as LookupCallback) : callback;
    const all = typeof options === 'object' && options !== null && options.all === true;
    if (all) cb(null, [{ address: resolved.address, family: resolved.family }]);
    else cb(null, resolved.address, resolved.family);
  }) as unknown as net.LookupFunction;
}

export function headersToRecord(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/** 构建响应解压流；HTTP 传输编码必须在业务解析前还原。 */
function createDecodedStream(res: http.IncomingMessage): { stream: NodeJS.ReadableStream; encoding: string } {
  const encoding = String(res.headers['content-encoding'] || '')
    .toLowerCase()
    .trim();
  if (!encoding || encoding === 'identity') return { stream: res, encoding: '' };

  let stream: NodeJS.ReadableStream = res;
  // 支持 gzip / deflate / br（含逗号分隔的多层编码，按反向顺序还原）
  const encodings = encoding
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const item of encodings.reverse()) {
    if (item === 'gzip' || item === 'x-gzip') stream = (stream as NodeJS.ReadableStream).pipe(zlib.createGunzip());
    else if (item === 'deflate') stream = (stream as NodeJS.ReadableStream).pipe(zlib.createInflate());
    else if (item === 'br') stream = (stream as NodeJS.ReadableStream).pipe(zlib.createBrotliDecompress());
    else throw new Error(`不支持的 Content-Encoding: ${item}`);
  }
  return { stream, encoding };
}

function requestOnce(url: URL, resolved: ResolvedAddress, options: SafeRequestOptions): Promise<SafeResponse> {
  return new Promise<SafeResponse>((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const method = (options.method || 'GET').toUpperCase();
    const hostname = stripIpv6Brackets(url.hostname);
    const body =
      options.body === undefined
        ? undefined
        : Buffer.isBuffer(options.body)
          ? options.body
          : Buffer.from(options.body, 'utf-8');

    const headers: Record<string, string> = { ...(options.headers || {}) };
    if (body && headers['Content-Length'] === undefined) headers['Content-Length'] = String(body.length);

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        lookup: createPinnedLookup(resolved),
        // 不跟随任何自动重定向；下面手动处理
      },
      (res) => {
        const status = res.statusCode as number;
        const location = res.headers.location;
        const maxBytes = Math.max(0, options.maxBytes);
        const contentEncoding = String(res.headers['content-encoding'] || '')
          .toLowerCase()
          .trim();
        const contentLength = Number.parseInt(String(res.headers['content-length'] || ''), 10);
        if (
          !contentEncoding &&
          Number.isFinite(contentLength) &&
          contentLength > maxBytes &&
          options.onExceed === 'error'
        ) {
          res.resume();
          reject(
            new Error(
              `页面过大 (${(contentLength / 1024 / 1024).toFixed(1)}MB)，超过 ${(maxBytes / 1024 / 1024).toFixed(0)}MB 限制`,
            ),
          );
          return;
        }

        if (REDIRECT_STATUSES.has(status) && location) {
          res.resume();
          resolve({
            status,
            headers: headersToRecord(res.headers),
            url: url.toString(),
            body: Buffer.alloc(0),
            truncated: false,
          });
          return;
        }

        let decoded: { stream: NodeJS.ReadableStream; encoding: string };
        try {
          decoded = createDecodedStream(res);
        } catch (err) {
          res.resume();
          reject(err);
          return;
        }

        const responseHeaders = headersToRecord(res.headers);
        if (decoded.encoding) {
          // 调用方拿到的是解压后的 body，不能继续暴露压缩元数据。
          delete responseHeaders['content-encoding'];
          delete responseHeaders['content-length'];
        }

        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        let settled = false;

        const destroyStreams = (): void => {
          try {
            (decoded.stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
          } catch {
            /* ignore */
          }
          try {
            res.destroy();
          } catch {
            /* ignore */
          }
        };

        const finish = (): void => {
          if (settled) return;
          settled = true;
          resolve({
            status,
            headers: responseHeaders,
            url: url.toString(),
            body: Buffer.concat(chunks),
            truncated,
          });
        };

        decoded.stream.on('data', (chunk: Buffer) => {
          if (settled) return;
          const remaining = maxBytes - total;
          if (chunk.length > remaining) {
            if (options.onExceed === 'error') {
              settled = true;
              destroyStreams();
              reject(new Error(`响应超过 ${maxBytes} 字节限制`));
              return;
            }
            if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
            total = maxBytes;
            truncated = true;
            settled = true;
            destroyStreams();
            resolve({
              status,
              headers: responseHeaders,
              url: url.toString(),
              body: Buffer.concat(chunks),
              truncated: true,
            });
            return;
          }
          chunks.push(chunk);
          total += chunk.length;
        });
        decoded.stream.on('end', finish);
        decoded.stream.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      },
    );

    let timeout: ReturnType<typeof setTimeout> | null = null;
    if (options.timeoutMs && options.timeoutMs > 0) {
      timeout = setTimeout(() => {
        req.destroy(new Error(`请求超时 (${Math.round(options.timeoutMs! / 1000)}s)`));
      }, options.timeoutMs);
    }

    const onAbort = (): void => {
      req.destroy(new DOMException('Aborted', 'AbortError'));
    };
    if (options.signal) {
      if (options.signal.aborted) {
        req.destroy(new DOMException('Aborted', 'AbortError'));
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    req.on('error', (err) => {
      if (timeout) clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => {
      if (timeout) clearTimeout(timeout);
      options.signal?.removeEventListener('abort', onAbort);
    });

    if (body) req.write(body);
    req.end();
  });
}

/** 安全的 HTTP 请求入口：手动重定向 + DNS pin + 流式大小限制。 */
export async function safeRequest(rawUrl: string, options: SafeRequestOptions): Promise<SafeResponse> {
  let current = rawUrl;
  let method = (options.method || 'GET').toUpperCase();
  let body = options.body;
  let headers = options.headers ? { ...options.headers } : undefined;
  let initialOrigin = '';
  const sensitiveHeaders = new Set(['authorization', 'cookie', 'proxy-authorization']);

  for (let hop = 0; hop <= (options.maxRedirects ?? 5); hop++) {
    const validation = validateSafeUrl(current, options.allowPrivateHosts === true);
    if (!validation.ok) throw new Error(validation.reason!);
    const url = validation.url!;
    if (hop === 0) {
      initialOrigin = url.origin.toLowerCase();
    } else if (url.origin.toLowerCase() !== initialOrigin && headers) {
      // 跨域重定向不转发认证/Cookie 头（与浏览器 fetch 行为一致）。
      headers = Object.fromEntries(Object.entries(headers).filter(([key]) => !sensitiveHeaders.has(key.toLowerCase())));
    }
    const resolved = await resolvePublicAddress(stripIpv6Brackets(url.hostname), options.allowPrivateHosts === true);
    const response = await requestOnce(url, resolved, { ...options, method, body, headers });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.location;
      if (typeof location !== 'string' || !location) return response;
      if (hop >= (options.maxRedirects ?? 5)) throw new Error('重定向次数过多');
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new Error(`无效的重定向地址: ${location}`);
      }
      current = next.toString();
      if (response.status === 303) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }
    return response;
  }
  throw new Error('重定向次数过多');
}
