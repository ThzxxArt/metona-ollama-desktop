/**
 * Tool Handlers - 系统与网络操作
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { spawn } from 'child_process';
import { checkPathAllowed, checkCommandAllowed } from '../tool-security.js';
import { mainWindow } from '../window-state.js';
import { sendLog, resolvePath, type ToolResult } from '../tool-handlers-shared.js';
import { getWorkspaceDir } from '../workspace.js';
import { getSetting, saveSetting } from '../db/sqlite.js';
import { getOllamaSecretStore } from '../ollama/secret-store.js';
import { browserOpen, browserExtract, browserClose } from '../browser.js';
import { checkPublicHttpUrl } from '../net-guard.js';
import { safeRequest } from '../net/safe-http.js';
// 纯 HTML 工具函数已抽取至独立模块（无 electron/fs 依赖，便于单元测试）
import { decodeHTMLEntities, htmlToText, htmlToMarkdown, isBlockedPage, computeRelevance } from '../html-utils.js';

// run_command / killToolProcess 已迁移至 tools/command.ts

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  engine: string;
  weight?: number;
  reachable?: boolean;
  _score?: number;
  _enhanced?: boolean;
}
type SearchToolResult = ToolResult & {
  results?: SearchResult[];
  query?: string;
  _fetched?: Array<{ url: string; title: string; content: string }>;
  _fetched_count?: number;
  _fallback_from?: 'searxng';
  _fallback_reason?: string;
};

/** HTTP 请求超时（毫秒），默认 900s，可通过 IPC 设置 */
let HTTP_TIMEOUT = 900_000;

/** 设置 HTTP 请求超时（毫秒），0=禁用超时 */
export function setHTTPTimeout(ms: number): void {
  HTTP_TIMEOUT = ms === 0 ? 0 : Math.max(5000, ms);
}

export function getHTTPTimeout(): number {
  return HTTP_TIMEOUT;
}

// ── LRU 搜索缓存 ──────────────────────────────────
interface CacheEntry {
  results: Array<{ title: string; url: string; snippet: string; engine: string; reachable?: boolean }>;
  time: number;
  engineStats?: Record<string, string>;
}
const _searchCache = new Map<string, CacheEntry>();
const CACHE_MAX = 200;
const CACHE_TTL = 5 * 60 * 1000; // 5 分钟

function cacheGet(query: string): CacheEntry | null {
  const entry = _searchCache.get(query);
  if (!entry) return null;
  if (Date.now() - entry.time > CACHE_TTL) {
    _searchCache.delete(query);
    return null;
  }
  return entry;
}
function cacheSet(query: string, entry: CacheEntry): void {
  if (_searchCache.size >= CACHE_MAX) {
    const firstKey = _searchCache.keys().next().value;
    if (firstKey !== undefined) _searchCache.delete(firstKey);
  }
  _searchCache.set(query, entry);
}

// ── 浏览器回退结果缓存 ─────────────────────────────
// 浏览器渲染耗时数秒，同一 URL 在多次搜索中可能被重复抓取
interface BrowserCacheEntry {
  text: string;
  time: number;
}
const _browserFetchCache = new Map<string, BrowserCacheEntry>();
const BROWSER_CACHE_MAX = 100;
const BROWSER_CACHE_TTL = 10 * 60 * 1000; // 10 分钟

function browserCacheGet(url: string): string | null {
  const entry = _browserFetchCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.time > BROWSER_CACHE_TTL) {
    _browserFetchCache.delete(url);
    return null;
  }
  return entry.text;
}
function browserCacheSet(url: string, text: string): void {
  if (_browserFetchCache.size >= BROWSER_CACHE_MAX) {
    const firstKey = _browserFetchCache.keys().next().value;
    if (firstKey !== undefined) _browserFetchCache.delete(firstKey);
  }
  _browserFetchCache.set(url, { text, time: Date.now() });
}

// ── 自动抓取结果缓存 ─────────────────────────────
// 搜索缓存命中或重复查询时，避免再次抓取相同结果页
const _autoFetchCache = new Map<string, { content: string; time: number }>();
const AUTO_FETCH_CACHE_MAX = 100;
const AUTO_FETCH_CACHE_TTL = 5 * 60 * 1000;

function autoFetchCacheGet(url: string): string | null {
  const entry = _autoFetchCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.time > AUTO_FETCH_CACHE_TTL) {
    _autoFetchCache.delete(url);
    return null;
  }
  return entry.content;
}

function autoFetchCacheSet(url: string, content: string): void {
  if (_autoFetchCache.size >= AUTO_FETCH_CACHE_MAX) {
    const firstKey = _autoFetchCache.keys().next().value;
    if (firstKey !== undefined) _autoFetchCache.delete(firstKey);
  }
  _autoFetchCache.set(url, { content, time: Date.now() });
}

// ── SearXNG 故障冷却 ────────────────────────────────
// 实例上游引擎全部不可用/服务异常时，60 秒内直接走内置引擎，
// 避免 Agent Loop 连续调用反复等待同一个失败实例；配置变化后立即解除冷却。
const SEARXNG_COOLDOWN_MS = 60 * 1000;
let _searxngCooldown: { until: number; reason: string; fingerprint: string } | null = null;

function buildSearxngFingerprint(): string {
  return JSON.stringify({
    url: normalizeSearxngBaseUrl(getSetting<string>('searxng_url', '')),
    engines: normalizeEngineList(getSetting<string>('searxng_engines', '')),
    format: String(getSetting<string>('searxng_format', 'json') || 'json')
      .trim()
      .toLowerCase(),
    language: String(getSetting<string>('searxng_language', '') || '').trim(),
    safesearch: getSetting<number>('searxng_safesearch', 1),
    authType: String(getSetting<string>('searxng_auth_type', 'bearer') || 'bearer')
      .trim()
      .toLowerCase(),
    hasAuthKey: Boolean(
      String(getOllamaSecretStore().getSearchKey() || getSetting<string>('searxng_auth_key', '') || '').trim(),
    ),
  });
}

function getSearxngCooldown(fingerprint: string): string | null {
  if (!_searxngCooldown) return null;
  if (_searxngCooldown.fingerprint !== fingerprint) {
    _searxngCooldown = null;
    return null;
  }
  if (Date.now() >= _searxngCooldown.until) {
    _searxngCooldown = null;
    return null;
  }
  return _searxngCooldown.reason;
}

function startSearxngCooldown(fingerprint: string, reason: string): void {
  _searxngCooldown = { until: Date.now() + SEARXNG_COOLDOWN_MS, reason, fingerprint };
}

/** 清空主进程内存中的搜索/抓取缓存与 SearXNG 冷却状态（测试与诊断用）。 */
export function resetWebSearchState(): void {
  _searchCache.clear();
  _browserFetchCache.clear();
  _autoFetchCache.clear();
  _searxngCooldown = null;
}

// ── 反爬请求头 ────────────────────────────────────
const UA_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
];
const LANG_POOL = ['zh-CN,zh;q=0.9,en;q=0.8', 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7', 'en-US,en;q=0.9,zh-CN;q=0.8'];

function jitter(ms: number): number {
  return ms + Math.floor(Math.random() * ms * 0.6);
}

/** 构建 fetch 请求头，根据尝试次数轮换 UA 和语言 */
function buildFetchHeaders(url: string, attemptIndex: number, useMobileUA: boolean = false): Record<string, string> {
  const ua = useMobileUA
    ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1'
    : UA_POOL[attemptIndex % UA_POOL.length];
  const lang = LANG_POOL[attemptIndex % LANG_POOL.length];
  let referer = 'https://www.google.com/';
  try {
    const u = new URL(url);
    referer = `${u.protocol}//${u.hostname}/`;
  } catch {
    /* ignore */
  }
  return {
    'User-Agent': ua,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': lang,
    'Accept-Encoding': 'gzip, deflate, br',
    'Cache-Control': 'no-cache',
    DNT: '1',
    Connection: 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    Pragma: 'no-cache',
    Referer: referer,
  };
}

/** 规范化 SearXNG 根地址：去尾部斜杠，兼容用户误填的 /search 后缀。 */
function normalizeSearxngBaseUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    const pathname = parsed.pathname
      .replace(/\/+$/, '')
      .replace(/\/search$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${pathname}`;
  } catch {
    return '';
  }
}

/** 规范化搜索结果 URL 用于去重：去 fragment、主机/协议小写、去默认端口与尾部斜杠，保留路径/查询大小写。 */
function normalizeResultUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.hostname.toLowerCase();
    let port = parsed.port;
    if ((protocol === 'http:' && port === '80') || (protocol === 'https:' && port === '443')) port = '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${protocol}//${host}${port ? `:${port}` : ''}${pathname}${parsed.search}`;
  } catch {
    return '';
  }
}

function normalizeEngineList(raw: string): string {
  return String(raw || '')
    .split(',')
    .map((engine) => engine.trim())
    .filter(Boolean)
    .join(',');
}

/** 清理搜索结果文本：移除内联 HTML 标签并解码实体、合并空白。 */
function cleanSearchText(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return decodeHTMLEntities(String(value).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

// ──────────────────────────────────────────────────
// web_fetch 重试配置
// ──────────────────────────────────────────────────
const FETCH_MAX_RETRIES = 3; // fetch 阶段最多重试 3 次
const FETCH_RETRY_DELAYS = [2000, 4000, 6000]; // 指数退避 (ms)，由 jitter() 随机化
/** 自动抓取最大条数硬上限 — 防止上下文爆炸 */
const MAX_AUTO_FETCH = 8;
/** 自动抓取单页内容字符上限 — 整页全文进结果会造成内存/上下文尖峰，
 *  最终仅靠 truncateToolResult 的 100k 兜底太晚；搜索场景 8k 字符足够 */
const AUTO_FETCH_MAX_CHARS = 8000;
/** fetch 全部失败后自动回退到浏览器渲染 */
const BROWSER_FALLBACK_ENABLED = true;
/** 内容过短阈值：小于此字符数且是 HTML 时，自动升级到浏览器渲染 */
const SHORT_CONTENT_THRESHOLD = 200;
/** 需要回退浏览器的 HTTP 状态码（反爬/拦截信号） */
const BROWSER_FALLBACK_STATUSES = new Set([403, 503, 429, 502]);
/** 空 Content-Type 时的 HTML 内容嗅探（支持前置注释与常见块级/标题标签） */
const HTML_SNIFF_RE =
  /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html|head|body|meta|title|div|p|article|section|main|header|footer|nav|aside|form|table|ul|ol|li|h[1-6]|span|a|pre|code|blockquote)\b/i;

/** 浏览器回退：打开 URL → 等待渲染 → 提取内容 */
async function browserFallback(url: string, maxChars: number): Promise<{ text: string; method: string } | null> {
  // 1) 检查浏览器回退缓存
  const cached = browserCacheGet(url);
  if (cached) {
    let text = cached;
    if (maxChars > 0 && text.length > maxChars) text = text.slice(0, maxChars);
    sendLog('info', `🌐 browser 缓存命中`, url.slice(0, 60));
    return { text, method: 'browser(cached)' };
  }

  try {
    const openResult = await browserOpen(url);
    if (!openResult.success) return null;
    await new Promise((r) => setTimeout(r, 2500)); // 等待 JS 渲染
    const extractResult = await browserExtract();
    await browserClose();
    if (extractResult.success && extractResult.text && extractResult.text.length > 0) {
      let text = extractResult.text;
      if (maxChars > 0 && text.length > maxChars) text = text.slice(0, maxChars);
      // 写入浏览器回退缓存（缓存完整文本，下次命中时再截断）
      if (extractResult.text.length >= 100) {
        browserCacheSet(url, extractResult.text);
      }
      return { text, method: 'browser' };
    }
    return null;
  } catch {
    try {
      await browserClose();
    } catch {
      /* */
    }
    return null;
  }
}

/** 从 HTML 头部嗅探 charset（仅看前 4KB），支持 <meta charset>、http-equiv 与 XML 声明。 */
function sniffHtmlMetaCharset(body: Buffer, contentType: string): string {
  const ct = String(contentType || '').toLowerCase();
  // 仅在 HTML/XML 或空 Content-Type 时嗅探，避免纯文本/二进制正文偶然命中
  if (ct && !ct.includes('html') && !ct.includes('xml')) return '';
  const head = body.subarray(0, 4096).toString('latin1');
  const match =
    /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-z0-9._:-]+)/i.exec(head) ||
    /<\?xml\b[^>]*\bencoding\s*=\s*["']([a-z0-9._:-]+)["']/i.exec(head);
  return match?.[1]?.toLowerCase() || '';
}

/**
 * 按 BOM / 响应头 charset / HTML meta charset 解码文本；缺省/非法 charset 回退 UTF-8。
 * 中文站点常见 GBK/GB18030/Big5，且经常只在 <meta> 中声明编码，不能一律按 UTF-8 解码。
 */
export function decodeResponseText(body: Buffer, contentType: string): string {
  // 1) BOM 优先级最高（UTF-16 页面若按 UTF-8 解码会满是 NUL 字符）
  if (body.length >= 2) {
    try {
      if (body[0] === 0xff && body[1] === 0xfe) return new TextDecoder('utf-16le').decode(body);
      if (body[0] === 0xfe && body[1] === 0xff) return new TextDecoder('utf-16be').decode(body);
    } catch {
      /* 编码不可用时继续后续探测 */
    }
  }

  const tryDecode = (charset: string): string | null => {
    if (!charset || charset === 'utf-8' || charset === 'utf8') return null;
    try {
      return new TextDecoder(charset).decode(body).replace(/^\uFEFF/, '');
    } catch {
      return null;
    }
  };

  // 2) HTTP 响应头 charset 优先；缺省/非法/不可用时再尝试 HTML meta 声明
  const headerCharset = /charset\s*=\s*["']?([^"';,\s]+)/i.exec(String(contentType || ''))?.[1]?.toLowerCase() || '';
  if (headerCharset === 'utf-8' || headerCharset === 'utf8') {
    return body.toString('utf-8').replace(/^\uFEFF/, '');
  }
  if (headerCharset) {
    const headerDecoded = tryDecode(headerCharset);
    if (headerDecoded !== null) return headerDecoded;
  }
  const metaDecoded = tryDecode(sniffHtmlMetaCharset(body, contentType));
  if (metaDecoded !== null) return metaDecoded;
  return body.toString('utf-8').replace(/^\uFEFF/, '');
}

export async function handleWebFetch(params: {
  url: string;
  max_chars?: number;
  extract_mode?: string;
  mobile_ua?: boolean;
  retry?: boolean;
}): Promise<ToolResult> {
  const rawUrl = String(params.url || '').trim();
  if (!/^https?:\/\//i.test(rawUrl)) {
    return { success: false, error: '仅支持 http/https 协议' };
  }
  let url: string;
  try {
    const parsedUrl = new URL(rawUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { success: false, error: '仅支持 http/https 协议' };
    }
    url = parsedUrl.toString();
  } catch {
    return { success: false, error: '无效 URL，仅支持 http/https 协议' };
  }

  // SSRF 防护：阻止访问环回/内网/链路本地地址（含域名解析后的真实 IP）
  const netCheck = await checkPublicHttpUrl(url);
  if (!netCheck.ok) {
    sendLog('warn', `🌐 web_fetch 安全拦截`, netCheck.reason || '');
    return {
      success: false,
      error: `安全拦截: ${netCheck.reason}（内网/本机地址访问已被禁用，防止提示注入探测本地服务）`,
    };
  }

  const rawMaxChars = Number(params.max_chars ?? 0);
  const maxChars = Number.isFinite(rawMaxChars) && rawMaxChars > 0 ? Math.floor(rawMaxChars) : 0; // 0 = 不截断
  const useMobileUA = params.mobile_ua === true;
  const shouldRetry = params.retry !== false; // 默认开启重试

  sendLog(
    'info',
    `🌐 web_fetch`,
    `${url} (${maxChars > 0 ? maxChars + ' chars' : '完整内容'}${useMobileUA ? ', 移动端UA' : ''})`,
  );

  // ── Phase 1 & 2: HTTP fetch with UA rotation + 反爬增强 ──
  let lastError = '';
  let fetchAttempts = 0;
  const maxAttempts = shouldRetry ? FETCH_MAX_RETRIES + 1 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    fetchAttempts++;
    if (attempt > 0) {
      const baseDelay = FETCH_RETRY_DELAYS[attempt - 1] || 5000;
      const delay = jitter(baseDelay);
      sendLog(
        'warn',
        `🌐 web_fetch 重试`,
        `第 ${attempt + 1}/${maxAttempts} 次, 等待 ${delay}ms, UA#${attempt % UA_POOL.length}`,
      );
      await new Promise((r) => setTimeout(r, delay));
    }

    const headers = buildFetchHeaders(url, attempt, useMobileUA);

    try {
      const MAX_BODY_SIZE = 10 * 1024 * 1024; // 10MB
      // 统一安全传输：手动重定向、DNS pin、流式 10MB 上限。
      const safe = await safeRequest(url, {
        headers,
        timeoutMs: HTTP_TIMEOUT,
        maxBytes: MAX_BODY_SIZE,
        onExceed: 'error',
      });

      if (safe.status < 200 || safe.status >= 300) {
        if (BROWSER_FALLBACK_STATUSES.has(safe.status) && BROWSER_FALLBACK_ENABLED) {
          lastError = `HTTP ${safe.status}`;
          sendLog('warn', `🌐 web_fetch HTTP ${safe.status}，触发浏览器回退`, url);
          break;
        }
        if (safe.status >= 500 && attempt < maxAttempts - 1) {
          lastError = `HTTP ${safe.status}（将重试）`;
          continue;
        }
        return {
          success: false,
          error: `HTTP ${safe.status}。可尝试用 browser action="open" 直接打开页面。`,
        };
      }

      const contentType = String(safe.headers['content-type'] || '');
      const contentTypeLower = contentType.toLowerCase();
      if (
        contentTypeLower &&
        !contentTypeLower.includes('text') &&
        !contentTypeLower.includes('html') &&
        !contentTypeLower.includes('json') &&
        !contentTypeLower.includes('xml')
      ) {
        return {
          success: false,
          error: `不支持的内容类型: ${contentType}。如果是二进制文件，请用 download_file 工具。`,
        };
      }

      let text = decodeResponseText(safe.body, contentType);
      // 空 content-type 时按内容嗅探；拦截页必须在 HTML→文本转换之前检测。
      const isHTML = contentTypeLower.includes('html') || (!contentTypeLower && HTML_SNIFF_RE.test(text));
      const blocked = isHTML && isBlockedPage(text);

      if (isHTML) {
        // 支持 extract_mode 参数 — 'markdown' 保留结构，'text' 纯文本（大小写不敏感）
        const extractMode = String(params.extract_mode || 'text').toLowerCase();
        text = extractMode === 'markdown' ? htmlToMarkdown(text) : htmlToText(text);
      }

      let blockedBrowserAttempted = false;
      if (blocked && BROWSER_FALLBACK_ENABLED) {
        blockedBrowserAttempted = true;
        sendLog('warn', `🌐 web_fetch 检测到拦截页`, '自动回退浏览器渲染');
        const browserResult = await browserFallback(url, maxChars);
        if (browserResult) {
          return {
            success: true,
            url,
            content: browserResult.text,
            content_type: 'text/html (browser)',
            status: safe.status,
            truncated: maxChars > 0 && browserResult.text.length >= maxChars,
            length: browserResult.text.length,
            retries: attempt,
            method: 'browser(blocked)',
          };
        }
      }

      // ── SPA/短内容自动升级到浏览器渲染 ──
      if (isHTML && text.length < SHORT_CONTENT_THRESHOLD && BROWSER_FALLBACK_ENABLED && !blockedBrowserAttempted) {
        sendLog('info', `🌐 web_fetch 内容过短(${text.length}字符)`, `自动升级到浏览器渲染: ${url}`);
        const browserResult = await browserFallback(url, maxChars);
        if (browserResult) {
          sendLog('success', `🌐 web_fetch 浏览器渲染完成`, `${browserResult.text.length} 字符`);
          return {
            success: true,
            url,
            content: browserResult.text,
            content_type: 'text/html (browser)',
            status: safe.status,
            truncated: maxChars > 0 && browserResult.text.length >= maxChars,
            length: browserResult.text.length,
            retries: attempt,
            method: 'browser',
          };
        }
        sendLog('warn', `🌐 web_fetch 浏览器渲染失败，使用原始内容`);
      }

      const truncated = maxChars > 0 && text.length > maxChars;
      if (truncated) text = text.slice(0, maxChars);

      sendLog(
        'success',
        `🌐 web_fetch 完成`,
        `HTTP ${safe.status} | ${text.length} chars${truncated ? ' (已截断)' : ''}${attempt > 0 ? ` | 重试${attempt}次后成功` : ''}`,
      );
      return {
        success: true,
        url: safe.url,
        content: text,
        content_type: contentType || (isHTML ? 'text/html' : 'text/plain'),
        status: safe.status,
        truncated: truncated || safe.truncated,
        length: text.length,
        retries: attempt,
        method: `fetch (UA#${attempt % UA_POOL.length})`,
      };
    } catch (err) {
      const errMsg = (err as Error).message;
      const isTimeout = /请求超时|timed?\s*out/i.test(errMsg);
      if (errMsg.includes('页面过大')) {
        return { success: false, error: errMsg };
      }
      if (errMsg.includes('响应超过')) {
        return { success: false, error: '页面过大 (超过 10MB)，已中止下载' };
      }
      if (/禁止访问|解析到内网|内网地址|不允许的协议|内嵌账号密码|无效 URL/.test(errMsg)) {
        return { success: false, error: errMsg.startsWith('安全拦截') ? errMsg : `安全拦截: ${errMsg}` };
      }
      if (errMsg.includes('重定向')) {
        return { success: false, error: errMsg };
      }
      if (isTimeout && attempt < maxAttempts - 1) {
        lastError = `请求超时 (${HTTP_TIMEOUT > 0 ? HTTP_TIMEOUT / 1000 : '∞'}s)（将重试）`;
        continue;
      }
      if (isTimeout) {
        // 超时 → 浏览器回退
        lastError = `请求超时 (${HTTP_TIMEOUT > 0 ? HTTP_TIMEOUT / 1000 : '∞'}s)`;
        sendLog('warn', `🌐 web_fetch 超时，触发浏览器回退`, url);
        break;
      }
      // 网络错误可重试
      if (attempt < maxAttempts - 1) {
        lastError = errMsg + '（将重试）';
        continue;
      }
      lastError = errMsg;
      // 最后一次也失败了 → 浏览器回退
      if (BROWSER_FALLBACK_ENABLED) {
        sendLog('warn', `🌐 web_fetch 所有 fetch 均失败(${errMsg})，触发浏览器回退`, url);
        break;
      }
      return { success: false, error: `fetch 失败: ${errMsg}。可尝试用 browser action="open" 直接打开页面。` };
    }
  }

  // ── Phase 3: 浏览器回退（fetch 全部失败后的最后手段）──
  if (BROWSER_FALLBACK_ENABLED) {
    sendLog('info', `🌐 web_fetch 回退到浏览器渲染`, url);
    const browserResult = await browserFallback(url, maxChars);
    if (browserResult) {
      sendLog('success', `🌐 web_fetch 浏览器渲染完成`, `${browserResult.text.length} 字符`);
      return {
        success: true,
        url,
        content: browserResult.text,
        content_type: 'text/html (browser)',
        status: 200,
        truncated: maxChars > 0 && browserResult.text.length >= maxChars,
        length: browserResult.text.length,
        retries: Math.max(0, fetchAttempts - 1),
        method: 'browser(fallback)',
      };
    }
    return {
      success: false,
      error: `fetch 和浏览器渲染均失败。${lastError ? '最后错误: ' + lastError : '请检查 URL 是否可访问。'}`,
    };
  }

  return { success: false, error: lastError || '所有重试均失败' };
}

/**
 * SearXNG 元搜索引擎 — JSON API 搜索
 * 支持 70+ 引擎聚合、隐私保护、无广告
 * v2: pageno 分页 + URL 去重 + 早退，准确满足 max_results
 */
async function handleWebSearchSearxng(
  query: string,
  maxResults: number,
  timeRange: string,
  _enhanceSnippets: boolean,
  fallbackMeta?: { reason?: string },
): Promise<ToolResult> {
  const url = getSetting<string>('searxng_url', '');
  if (!String(url || '').trim()) {
    return { success: false, error: 'SearXNG API 地址未配置。请在 SearXNG 设置中填写 API 地址。' };
  }
  const baseUrl = normalizeSearxngBaseUrl(url);
  if (!baseUrl) {
    return {
      success: false,
      error: 'SearXNG API 地址格式不正确，需以 http:// 或 https:// 开头且不包含内嵌账号密码。',
    };
  }
  const engines = normalizeEngineList(getSetting<string>('searxng_engines', ''));
  const language = String(getSetting<string>('searxng_language', '') || '').trim();
  const safesearch = getSetting<number>('searxng_safesearch', 1);
  const cfgTimeRange = String(getSetting<string>('searxng_time_range', '') || '').trim();
  const effectiveTimeRange = String(timeRange || cfgTimeRange || '').trim();
  const cfgMaxResults = Number(getSetting<number>('searxng_max_results', 0)) || 0;
  const effectiveMax = Math.max(1, Math.min(cfgMaxResults > 0 ? cfgMaxResults : maxResults, 100));

  const format = String(getSetting<string>('searxng_format', 'json') || 'json').toLowerCase();
  const isHtml = format === 'html';
  const searxngCacheKey = `searxng:${JSON.stringify({
    baseUrl,
    query,
    effectiveMax,
    effectiveTimeRange,
    engines,
    language,
    safesearch,
  })}`;

  const authType = String(getSetting<string>('searxng_auth_type', 'bearer') || 'bearer')
    .trim()
    .toLowerCase();
  // Key 已迁移到 safeStorage 加密槽；旧数据库明文值仅作为一次性迁移来源。
  let authKey = String(getOllamaSecretStore().getSearchKey() || '').trim();
  if (!authKey) {
    const legacyKey = String(getSetting<string>('searxng_auth_key', '') || '').trim();
    if (legacyKey) {
      authKey = legacyKey;
      void getOllamaSecretStore()
        .setSearchKey(legacyKey)
        .then((result) => {
          // 仅当加密持久化成功时清除 SQLite 旧明文；持久化失败保留旧值，下次启动可重试迁移。
          if (result.success && result.persisted) saveSetting('searxng_auth_key', '');
        })
        .catch(() => {});
    }
  }

  const searchStatusError = (status: number, apiUrl: string): ToolResult => {
    const authHint =
      status === 401 || status === 403 ? `（认证失败：请检查 Basic 账号:密码 或 Bearer Token 配置）` : '';
    return {
      success: false,
      error: `SearXNG 搜索失败 (HTTP ${status})${authHint}。请检查 SearXNG 实例是否运行正常：${url}。`,
      _searxng_url: apiUrl,
    };
  };

  sendLog('info', `🔍 SearXNG 搜索`, `"${query}" → ${baseUrl} (${format}) 期望=${effectiveMax}条`);

  // 构建请求头
  const buildHeaders = (apiUrl: string) => {
    const headers = buildFetchHeaders(apiUrl, 0);
    if (authKey) {
      if (authType === 'basic') {
        headers['Authorization'] = 'Basic ' + Buffer.from(authKey).toString('base64');
      } else {
        headers['Authorization'] = `Bearer ${authKey}`;
      }
    }
    return headers;
  };

  // 构建单页请求 URL
  const buildPageUrl = (pageno: number, relaxed = false) => {
    const params = new URLSearchParams({ q: query });
    if (!isHtml) params.set('format', 'json');
    if (!relaxed && engines) params.set('engines', engines);
    if (!relaxed && language) params.set('language', language);
    if (safesearch > 0) params.set('safesearch', String(safesearch));
    if (!relaxed && effectiveTimeRange) params.set('time_range', effectiveTimeRange);
    if (pageno > 1) params.set('pageno', String(pageno));
    return `${baseUrl}/search?${params.toString()}`;
  };

  try {
    // ── JSON 模式结果缓存（5 分钟 LRU，与内置引擎缓存一致）──
    if (!isHtml) {
      const cached = cacheGet(searxngCacheKey);
      if (cached) {
        sendLog('success', `🔍 SearXNG 缓存命中`, `"${query}" → ${cached.results.length} 条`);
        const cachedResult = buildSearchResponse(cached.results, effectiveMax, true, cached.engineStats, query);
        cachedResult._mode = 'searxng';
        return cachedResult;
      }
    }

    // ── HTML 模式：单页返回原始网页文本，让 AI 自行分析（不分页）──
    if (isHtml) {
      const apiUrl = buildPageUrl(1);
      const headers = buildHeaders(apiUrl);
      let safe;
      try {
        safe = await safeRequest(apiUrl, {
          headers,
          timeoutMs: HTTP_TIMEOUT,
          maxBytes: 10 * 1024 * 1024,
          onExceed: 'error',
          allowPrivateHosts: true, // 用户显式配置的自建 SearXNG 可位于内网
        });
      } catch (err) {
        return {
          success: false,
          error: `SearXNG 搜索失败 (${(err as Error).message})。请检查 SearXNG 实例是否运行正常：${url}。`,
          _searxng_url: apiUrl,
        };
      }
      if (safe.status < 200 || safe.status >= 300) {
        return searchStatusError(safe.status, apiUrl);
      }
      const html = decodeResponseText(safe.body, String(safe.headers['content-type'] || 'text/html'));
      const text = htmlToText(html);
      sendLog('success', `🔍 SearXNG HTML 完成`, `${text.length} 字符`);
      return {
        success: true,
        _mode: 'searxng',
        url: apiUrl,
        content: text,
        content_type: 'text/html',
        length: text.length,
        truncated: false,
        format: 'html',
        _hint: '这是 SearXNG 搜索结果页面的纯文本提取。请从中提取有用的搜索结果信息来回答用户问题。',
      };
    }

    // ── JSON 模式：分页请求 + URL 去重 + 早退 ──
    const MAX_PAGES = 5; // 最大翻页数，防滥用
    const seenUrls = new Set<string>(); // URL 归一化去重
    const allResults: Array<{ title: string; url: string; content: string; engine: string }> = [];
    const allEngineNames = new Set<string>();
    const allUnresponsive: Array<[string, string]> = [];
    let pagesFetched = 0;
    let relaxedFilters = false;

    for (let pageno = 1; pageno <= MAX_PAGES; pageno++) {
      // 已够，早退
      if (allResults.length >= effectiveMax) break;

      const apiUrl = buildPageUrl(pageno, relaxedFilters);
      const headers = buildHeaders(apiUrl);
      let safe;
      try {
        safe = await safeRequest(apiUrl, {
          headers,
          timeoutMs: HTTP_TIMEOUT,
          maxBytes: 10 * 1024 * 1024,
          onExceed: 'error',
          allowPrivateHosts: true,
        });
      } catch (err) {
        if (pageno === 1) {
          if (fallbackMeta) fallbackMeta.reason = `SearXNG 请求失败 (${(err as Error).message})`;
          return {
            success: false,
            error: `SearXNG 搜索失败 (${(err as Error).message})。请检查 SearXNG 实例是否运行正常：${url}。`,
            _searxng_url: apiUrl,
          };
        }
        sendLog(
          'warn',
          `🔍 SearXNG 翻页失败`,
          `pageno=${pageno} ${(err as Error).message}, 使用已有 ${allResults.length} 条结果`,
        );
        break;
      }
      if (safe.status < 200 || safe.status >= 300) {
        if (pageno === 1) {
          if (fallbackMeta && safe.status >= 500) {
            fallbackMeta.reason = `SearXNG 服务异常 (HTTP ${safe.status})`;
          }
          return searchStatusError(safe.status, apiUrl);
        }
        sendLog(
          'warn',
          `🔍 SearXNG 翻页失败`,
          `pageno=${pageno} HTTP ${safe.status}, 使用已有 ${allResults.length} 条结果`,
        );
        break;
      }

      let rawData: unknown;
      try {
        rawData = JSON.parse(safe.body.toString('utf-8'));
      } catch {
        return {
          success: false,
          error: 'SearXNG 搜索异常: 返回了无效 JSON。请确认实例已开启 JSON 格式输出。',
          _searxng_url: apiUrl,
        };
      }
      if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
        return {
          success: false,
          error: 'SearXNG 搜索异常: 返回的数据结构无效（顶层不是对象）。',
          _searxng_url: apiUrl,
        };
      }
      const data = rawData as {
        results?: unknown;
        unresponsive_engines?: unknown;
      };
      if (data.results !== undefined && !Array.isArray(data.results)) {
        return {
          success: false,
          error: 'SearXNG 搜索异常: 返回的数据结构无效（results 不是数组）。',
          _searxng_url: apiUrl,
        };
      }

      const pageResults = Array.isArray(data.results) ? data.results : [];
      if (Array.isArray(data.unresponsive_engines)) {
        for (const item of data.unresponsive_engines) {
          if (Array.isArray(item) && item.length >= 2) {
            allUnresponsive.push([String(item[0] ?? ''), String(item[1] ?? '')]);
          }
        }
      }

      // 部分实例对 language/engines/time_range 组合会返回 0 条（例如 zh-CN）。
      // 首屏空结果时放宽这些过滤重试一次，避免把“过滤太窄”误报成“没有结果”。
      if (pageno === 1 && !relaxedFilters && pageResults.length === 0 && (engines || language || effectiveTimeRange)) {
        relaxedFilters = true;
        pageno--;
        sendLog(
          'warn',
          '🔍 SearXNG 空结果，放宽语言/引擎/时间过滤重试',
          `engines=${engines || '-'} language=${language || '-'} time=${effectiveTimeRange || '-'}`,
        );
        continue;
      }

      pagesFetched++;

      let newCount = 0;
      for (const rawResult of pageResults) {
        if (!rawResult || typeof rawResult !== 'object' || Array.isArray(rawResult)) continue;
        const r = rawResult as Record<string, unknown>;
        const rawUrl = typeof r.url === 'string' ? r.url.trim() : '';
        const normalizedUrl = normalizeResultUrl(rawUrl);
        if (!normalizedUrl || seenUrls.has(normalizedUrl)) continue;
        const title = cleanSearchText(r.title);
        const content = cleanSearchText(r.content);
        if (!title && !content) continue;
        const engineName = typeof r.engine === 'string' && r.engine.trim() ? r.engine.trim() : 'searxng';
        seenUrls.add(normalizedUrl);
        allEngineNames.add(engineName);
        allResults.push({ title, url: rawUrl, content, engine: engineName });
        newCount++;
        if (allResults.length >= effectiveMax) break;
      }

      sendLog(
        'info',
        `🔍 SearXNG 翻页`,
        `pageno=${pageno} → ${pageResults.length}条, 去重后${newCount}条新 (累计${allResults.length})`,
      );

      // 本页没有新结果 → 没有更多了，早退
      if (newCount === 0) {
        sendLog('info', `🔍 SearXNG 早退`, `pageno=${pageno} 无新结果，停止翻页`);
        break;
      }
    }

    if (allResults.length === 0) {
      const unavailable = [...new Map(allUnresponsive.map(([engine, reason]) => [engine, reason])).entries()]
        .filter(([engine]) => engine)
        .map(([engine, reason]) => `${engine}: ${reason}`)
        .join('; ');
      // 有引擎报错却 0 结果，说明实例上游搜索能力受损（而非关键词真的无结果）；
      // 交给外层回退内置引擎，避免搜索整体不可用。
      if (fallbackMeta && allUnresponsive.length > 0) {
        fallbackMeta.reason = `实例引擎全部不可用${unavailable ? `（不可用引擎: ${unavailable}）` : ''}`;
      }
      return {
        success: false,
        error: `SearXNG 未返回任何结果，请尝试其他关键词或调整搜索引擎配置${unavailable ? `（不可用引擎: ${unavailable}）` : ''}`,
      };
    }

    // 最终裁剪到 effectiveMax
    const finalResults = allResults.slice(0, effectiveMax);

    // 构建引擎统计
    const engineStats: Record<string, string> = {};
    for (const engine of allEngineNames) {
      engineStats[engine] = `${finalResults.filter((r) => r.engine === engine).length} 条`;
    }
    for (const [eng, reason] of allUnresponsive) {
      engineStats[eng] = `⚠️ ${reason}`;
    }

    sendLog(
      'success',
      `🔍 SearXNG 完成`,
      `${finalResults.length} 条结果 (${pagesFetched}页), 引擎: ${[...allEngineNames].join(', ')}`,
    );

    const mappedResults = finalResults.map((r) => ({
      title: r.title,
      url: r.url,
      snippet: r.content,
      engine: `searxng:${r.engine}`,
      weight: 80,
      reachable: true,
    }));
    cacheSet(searxngCacheKey, { results: mappedResults, time: Date.now(), engineStats });
    const result = buildSearchResponse(mappedResults, effectiveMax, false, engineStats, query);
    result._mode = 'searxng';
    return result;
  } catch (err) {
    sendLog('error', `🔍 SearXNG 异常`, (err as Error).message);
    return { success: false, error: `SearXNG 搜索异常: ${(err as Error).message}` };
  }
}

/** 把内置引擎结果标记为 SearXNG 回退结果（保留原有结果与自动抓取内容）。 */
function annotateSearxngFallback(result: ToolResult, reason: string): ToolResult {
  if (!result.success) return result;
  const searchResult = result as SearchToolResult;
  searchResult._mode = 'builtin';
  searchResult._fallback_from = 'searxng';
  searchResult._fallback_reason = reason;
  const engineStats = { ...((searchResult.engine_stats as Record<string, string> | undefined) || {}) };
  engineStats.searxng = `已回退内置引擎（${reason}）`;
  searchResult.engine_stats = engineStats;
  if (typeof searchResult.formatted === 'string') {
    const firstNewline = searchResult.formatted.indexOf('\n');
    const note = `[SearXNG 不可用: ${reason} — 已自动回退内置搜索引擎]`;
    searchResult.formatted =
      firstNewline >= 0
        ? `${searchResult.formatted.slice(0, firstNewline + 1)}${note}\n${searchResult.formatted.slice(firstNewline + 1)}`
        : `${note}\n${searchResult.formatted}`;
  }
  return searchResult;
}

/**
 * 内置四引擎搜索 — 并行请求 Bing / 百度 / 搜狗 / 360搜索，智能排序后返回。
 * 同时作为 SearXNG 上游引擎不可用/服务异常时的自动回退路径。
 */
async function handleWebSearchBuiltin(
  query: string,
  maxResults: number,
  timeRange: string,
  enhanceSnippets: boolean,
): Promise<ToolResult> {
  const cacheKey = `${query}|${maxResults}|${timeRange}|${enhanceSnippets ? 'enhanced' : 'plain'}`;

  // ── 时间范围 → URL 参数映射 ──
  let bingFreshness = '';
  if (timeRange) {
    const tr = timeRange.toLowerCase();
    if (tr === 'day' || tr === '1d' || tr === '一天') {
      bingFreshness = 'Day';
    } else if (tr === 'week' || tr === '1w' || tr === '一周') {
      bingFreshness = 'Week';
    } else if (tr === 'month' || tr === '1m' || tr === '一月') {
      bingFreshness = 'Month';
    }
  }

  // ── 1. 检查缓存 ──
  const cached = cacheGet(cacheKey);
  if (cached) {
    sendLog('success', `🔍 web_search 缓存命中`, `"${query}" → ${cached.results.length} 条`);
    const cachedResult = buildSearchResponse(cached.results, maxResults, true, undefined, query);
    cachedResult._mode = 'builtin';
    return cachedResult;
  }

  sendLog('info', `🔍 web_search`, `"${query}" (${maxResults} 条) [并行]`);

  // ── 2. 并行请求所有搜索引擎（走 safe-http：整包超时/大小限制/重定向逐跳校验/字符集解码）──
  const fetchEnginePage = async (label: string, url: string): Promise<string> => {
    const safe = await safeRequest(url, {
      headers: buildFetchHeaders(url, 0),
      timeoutMs: HTTP_TIMEOUT,
      maxBytes: 4 * 1024 * 1024,
      onExceed: 'error',
    });
    if (safe.status < 200 || safe.status >= 300) throw new Error(`${label} HTTP ${safe.status}`);
    return decodeResponseText(safe.body, String(safe.headers['content-type'] || 'text/html'));
  };
  const engines: Array<{
    name: string;
    weight: number;
    fetcher: () => Promise<Array<{ title: string; url: string; snippet: string }>>;
  }> = [
    {
      name: 'bing',
      weight: 90,
      fetcher: async () => {
        const bingUrl = `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=${maxResults}${bingFreshness ? '&freshness=' + bingFreshness : ''}`;
        return parseBingResults(await fetchEnginePage('Bing', bingUrl), maxResults);
      },
    },
    {
      name: 'baidu',
      weight: 80,
      fetcher: async () => {
        const baiduUrl = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${maxResults}`;
        return parseBaiduResults(await fetchEnginePage('百度', baiduUrl), maxResults);
      },
    },
    {
      name: 'sogou',
      weight: 75,
      fetcher: async () => {
        const sogouUrl = `https://www.sogou.com/web?query=${encodeURIComponent(query)}`;
        return parseSogouResults(await fetchEnginePage('搜狗', sogouUrl), maxResults);
      },
    },
    {
      name: '360搜索',
      weight: 75,
      fetcher: async () => {
        const soUrl = `https://www.so.com/s?q=${encodeURIComponent(query)}`;
        return parse360Results(await fetchEnginePage('360', soUrl), maxResults);
      },
    },
  ];

  // 所有引擎并行执行，收集结果
  const settled = await Promise.allSettled(
    engines.map((e) => e.fetcher().then((results) => ({ engine: e.name, results }))),
  );

  // 汇总各引擎结果，合并去重（保留引擎和权重信息）
  const engineWeights = new Map(engines.map((e) => [e.name, e.weight]));
  const allResults: Array<{
    title: string;
    url: string;
    snippet: string;
    engine: string;
    weight: number;
    reachable?: boolean;
    _enhanced?: boolean;
  }> = [];
  const seenUrls = new Set<string>();
  const engineStats: Record<string, string> = {};

  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    const engineName = engines[i].name;
    if (s.status === 'fulfilled') {
      const r = s.value;
      engineStats[engineName] = `${r.results.length} 条`;
      for (const item of r.results) {
        const normalized = normalizeResultUrl(item.url);
        if (normalized && !seenUrls.has(normalized)) {
          seenUrls.add(normalized);
          allResults.push({ ...item, engine: engineName, weight: engineWeights.get(engineName) || 50 });
        }
      }
    } else {
      engineStats[engineName] = `失败: ${(s.reason as Error)?.message || 'timeout'}`;
      sendLog('warn', `🔍 ${engineName} 搜索失败`, (s.reason as Error)?.message || '未知');
    }
  }

  if (allResults.length === 0) {
    const failed = Object.entries(engineStats)
      .map(([engine, stat]) => `${engine}: ${stat}`)
      .join('; ');
    return {
      success: false,
      error: `所有搜索引擎均未返回结果，请尝试其他关键词${failed ? `（${failed}）` : ''}`,
    };
  }

  // ── 3. 清理摘要 ──
  for (const r of allResults) {
    r.title = r.title
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    r.snippet = r.snippet
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ── 4. URL 可达性预检（只取响应头，立即取消 body 下载）+ 质量评分 ──
  const topResults = allResults.slice(0, Math.min(maxResults * 2, allResults.length)); // 多检查一些用于排序
  const CONCURRENCY = 5;
  for (let i = 0; i < topResults.length; i += CONCURRENCY) {
    const batch = topResults.slice(i, i + CONCURRENCY);
    const checks = batch.map(async (r) => {
      try {
        // 可达性预检也走安全传输：3xx 会逐跳校验，内网/环回直接拒绝。
        // maxBytes=1 让响应在首字节后立即停止，避免传输完整页面。
        const resp = await safeRequest(r.url, {
          headers: {
            'User-Agent': UA_POOL[0],
            Accept: 'text/html,*/*',
          },
          timeoutMs: 3000,
          maxBytes: 1,
          onExceed: 'truncate',
        });
        r.reachable = resp.status >= 200 && resp.status < 400;
      } catch {
        r.reachable = false;
      }
    });
    await Promise.allSettled(checks);
  }

  // ── 5. 智能排序：可达优先 + 引擎权重 + 摘要质量 ──
  const scored = topResults.map((r) => {
    let score = (r.weight / 100) * 50; // 引擎权重贡献 50%
    if (r.reachable === true)
      score += 30; // 可达 +30
    else if (r.reachable === false) score -= 20; // 不可达 -20
    // 摘要质量：越长越好（上限100字符），有内容的加分
    const snippetLen = Math.min(r.snippet.length, 100);
    score += (snippetLen / 100) * 20; // 摘要质量贡献 20%
    return { ...r, _score: Math.round(score * 10) / 10 };
  });

  scored.sort((a, b) => b._score - a._score);

  // ── 5.5 摘要自动增强：snippet 太短/为空时，用 web_fetch 补充 top 3 ──
  if (enhanceSnippets) {
    const needEnhance = scored
      .slice(0, Math.min(5, maxResults))
      .filter((r) => r.snippet.length < 30 && r.reachable !== false);
    if (needEnhance.length > 0) {
      sendLog('info', `🔍 自动补充摘要`, `${needEnhance.length} 个结果摘要过短，尝试 web_fetch`);
      const enhanced = await Promise.allSettled(
        needEnhance.slice(0, 3).map(async (r) => {
          try {
            const fetchResult = await handleWebFetch({ url: r.url, max_chars: 500, retry: false });
            if (fetchResult.success && fetchResult.content) {
              const text = String(fetchResult.content).replace(/\s+/g, ' ').trim();
              r.snippet = text.length > 200 ? text.slice(0, 200) + '…' : text;
              r._enhanced = true;
            }
          } catch {
            /* enhancement is optional */
          }
        }),
      );
      const enhancedCount = enhanced.filter((e) => e.status === 'fulfilled').length;
      if (enhancedCount > 0) sendLog('success', `🔍 摘要增强完成`, `${enhancedCount} 个`);
    }
  }

  // 截取最终结果
  const finalResults = scored.slice(0, maxResults);

  // ── 6. 缓存结果 ──
  cacheSet(cacheKey, { results: finalResults, time: Date.now() });

  const finalResult = buildSearchResponse(finalResults, maxResults, false, engineStats, query);
  finalResult._mode = 'builtin';
  return finalResult;
}

/**
 * Web Search — 联网搜索（并行多引擎 + LRU 缓存 + 智能排序 + 时间过滤 + 摘要增强）
 * 同时请求 Bing / 百度 / 搜狗 / 360搜索，智能排序后返回
 * 如果启用了 SearXNG，则使用 SearXNG JSON API；实例引擎不可用/服务异常时自动回退内置引擎
 */
export async function handleWebSearch(params: {
  query: string;
  max_results?: number;
  time_range?: string;
  enhance_snippets?: boolean;
  fetch_top?: number;
}): Promise<ToolResult> {
  try {
    const query = String(params.query || '').trim();
    if (!query) {
      return { success: false, error: '搜索关键词不能为空' };
    }

    const rawMaxResults = Number(params.max_results);
    const maxResults =
      Number.isFinite(rawMaxResults) && rawMaxResults > 0 ? Math.min(Math.floor(rawMaxResults), 30) : 30;
    const timeRange = String(params.time_range || '').trim();
    const enhanceSnippets = params.enhance_snippets !== false;
    const rawFetchTop = Number(params.fetch_top);
    const requestedFetchTop = Number.isFinite(rawFetchTop) && rawFetchTop > 0 ? Math.floor(rawFetchTop) : 5;
    const aiFetchTop = Math.min(Math.max(3, requestedFetchTop), MAX_AUTO_FETCH);

    // 内置引擎默认：使用 AI 指定条数 + 顺序抓取
    let fetchTop = Math.min(aiFetchTop, MAX_AUTO_FETCH);
    let fetchMode: 'sequential' | 'random' = 'sequential';

    let result: ToolResult;

    // ── SearXNG 模式 ──
    const searxngEnabled = getSetting<boolean>('searxng_enabled', false);
    if (searxngEnabled) {
      // SearXNG 模式下读取用户面板设置的抓取条数和类型
      const userFetchCount = getSetting<number>('fetch_count', 0);
      fetchMode = (getSetting<string>('fetch_mode', 'sequential') || 'sequential') as 'sequential' | 'random';
      fetchTop = Math.min(
        Number.isFinite(userFetchCount) && userFetchCount > 0 ? Math.max(3, Math.floor(userFetchCount)) : aiFetchTop,
        MAX_AUTO_FETCH,
      );
      sendLog(
        'info',
        `🔍 web_search → SearXNG 模式`,
        `"${query}" | 抓取=${fetchTop}条 ${fetchMode === 'random' ? '随机' : '顺序'}`,
      );

      const fingerprint = buildSearxngFingerprint();
      const cooldownReason = getSearxngCooldown(fingerprint);
      if (cooldownReason) {
        // 冷却期内直接走内置引擎，避免 Agent Loop 反复等待同一个故障实例
        const cooldownFallbackReason = `SearXNG 冷却中（${cooldownReason}）`;
        sendLog('warn', `🔍 SearXNG 冷却中，直接使用内置引擎`, cooldownReason);
        const fallbackResult = await handleWebSearchBuiltin(query, maxResults, timeRange, enhanceSnippets);
        if (fallbackResult.success) {
          result = annotateSearxngFallback(fallbackResult, cooldownFallbackReason);
        } else {
          result = {
            success: false,
            error: `SearXNG 暂时不可用（${cooldownFallbackReason}），内置引擎回退也失败: ${String(fallbackResult.error || '未知错误')}`,
          };
        }
      } else {
        const fallbackMeta: { reason?: string } = {};
        const searxngResult = await handleWebSearchSearxng(query, maxResults, timeRange, enhanceSnippets, fallbackMeta);
        if (searxngResult.success || !fallbackMeta.reason) {
          result = searxngResult;
        } else {
          const reason = fallbackMeta.reason;
          sendLog('warn', `🔍 SearXNG 不可用，回退内置搜索引擎`, reason);
          startSearxngCooldown(fingerprint, reason);
          const fallbackResult = await handleWebSearchBuiltin(query, maxResults, timeRange, enhanceSnippets);
          if (fallbackResult.success) {
            result = annotateSearxngFallback(fallbackResult, reason);
          } else {
            result = {
              success: false,
              error: `SearXNG 不可用（${reason}），内置引擎回退也失败: ${String(fallbackResult.error || '未知错误')}`,
              ...(searxngResult._searxng_url ? { _searxng_url: searxngResult._searxng_url } : {}),
            };
          }
        }
      }
    } else {
      sendLog('info', `🔍 web_search → 内置引擎`, `"${query}" | 抓取=${fetchTop}条 顺序`);
      result = await handleWebSearchBuiltin(query, maxResults, timeRange, enhanceSnippets);
    }

    // ── 自动抓取前 N 条完整内容 ──
    if (fetchTop > 0 && result.success && (result as SearchToolResult).results) {
      result = await applyAutoFetch(result, fetchTop, fetchMode);
    }

    return result;
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
}

/** 对搜索结果的前 fetchTop 条自动调用 web_fetch 获取完整内容
 *  @param fetchMode 'sequential'=顺序抓取前N条 | 'random'=从结果中随机选取N条
 *  抓取失败时：先依赖 handleWebFetch 内置的浏览器回退，全部失败后随机选 1 条未抓取的补充抓取 */

async function applyAutoFetch(
  result: ToolResult,
  fetchTop: number,
  fetchMode: 'sequential' | 'random' = 'sequential',
): Promise<ToolResult> {
  const searchResult = result as SearchToolResult;
  const results = searchResult.results;
  if (!results || results.length === 0) return result;

  const count = Math.min(fetchTop, results.length, MAX_AUTO_FETCH);

  // ── 相关性过滤：只抓取标题与搜索词至少有部分匹配的结果 ──
  // 从搜索结果中反向获取原始 query（若有）作为过滤依据
  const searchQuery = searchResult.query || '';
  const scoredResults = results.map((r, idx) => {
    const relevance = computeRelevance(searchQuery, r.title, r.snippet);
    return { ...r, _idx: idx, _relevance: relevance };
  });
  // 按相关性降序排列（相关性高的优先抓取）
  scoredResults.sort((a, b) => b._relevance - a._relevance);
  // 过滤掉明显无关的结果（相关性为 0）
  const relevantResults = scoredResults.filter((r) => r._relevance > 0);
  const skippedCount = results.length - relevantResults.length;
  if (skippedCount > 0) {
    sendLog(
      'info',
      `🔍 相关性过滤: ${skippedCount} 条无关结果已跳过`,
      results
        .filter((_, i) => !relevantResults.some((rr) => rr._idx === i))
        .map((r) => r.title.slice(0, 30))
        .join(', '),
    );
  }
  const effectiveResults = relevantResults.length > 0 ? relevantResults : scoredResults; // fallback: 全部无关时仍抓取

  // ── 构建抓取列表 ──
  let fetchList: Array<{ url: string; title: string; originalIndex: number }>;
  if (fetchMode === 'random') {
    // Fisher-Yates 洗牌索引，取前 count 个
    const indices = effectiveResults.slice(0, Math.min(count * 2, effectiveResults.length)).map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
    fetchList = indices.slice(0, count).map((idx) => ({
      url: effectiveResults[idx].url,
      title: effectiveResults[idx].title,
      originalIndex: effectiveResults[idx]._idx,
    }));
  } else {
    fetchList = effectiveResults.slice(0, count).map((r) => ({
      url: r.url,
      title: r.title,
      originalIndex: r._idx,
    }));
  }

  const modeLabel = fetchMode === 'random' ? '随机' : '顺序';
  sendLog(
    'info',
    `⬇️ 自动抓取 ${fetchList.length} 条网页 (${modeLabel})`,
    fetchList.map((r) => r.title.slice(0, 30)).join(', '),
  );

  const fetched: Array<{ url: string; title: string; content: string }> = [];
  const fetchedUrls = new Set<string>();
  const failedUrls = new Set<string>();

  /** 尝试抓取单条 URL，成功则加入 fetched */
  const tryFetchOne = async (url: string, title: string): Promise<boolean> => {
    // 已成功抓取过就视为成功，不能计入失败数。
    if (fetchedUrls.has(url)) return true;
    const cachedContent = autoFetchCacheGet(url);
    if (cachedContent) {
      fetched.push({ url, title, content: cachedContent });
      fetchedUrls.add(url);
      sendLog('debug', `  ✅ ${title.slice(0, 40)} (缓存命中 ${cachedContent.length} 字)`);
      return true;
    }
    try {
      const fetchResult = await handleWebFetch({ url, retry: false, max_chars: AUTO_FETCH_MAX_CHARS });
      if (fetchResult.success && fetchResult.content) {
        const content = String(fetchResult.content);
        fetched.push({ url, title, content });
        fetchedUrls.add(url);
        autoFetchCacheSet(url, content);
        sendLog('debug', `  ✅ ${title.slice(0, 40)} (${content.length} 字)`);
        return true;
      } else {
        sendLog('warn', `  ❌ ${title.slice(0, 50)} — ${fetchResult.error || '无内容'}`);
      }
    } catch (e) {
      sendLog('warn', `  ❌ ${title.slice(0, 50)} — ${(e as Error).message}`);
    }
    return false;
  };

  for (const item of fetchList) {
    if (fetchedUrls.has(item.url)) continue;
    const ok = await tryFetchOne(item.url, item.title);
    if (!ok) {
      failedUrls.add(item.url);
      // ── 失败重试：从剩余未抓取结果中随机选 1 条 ──
      const unfetched = results.filter((r, idx) => !fetchedUrls.has(r.url) && !failedUrls.has(r.url));
      if (unfetched.length > 0) {
        const pick = unfetched[Math.floor(Math.random() * unfetched.length)];
        sendLog('info', `🔄 ${item.title.slice(0, 30)} 抓取失败，随机重试: ${pick.title.slice(0, 40)}`);
        const retryOk = await tryFetchOne(pick.url, pick.title);
        if (!retryOk) {
          failedUrls.add(pick.url);
        }
      }
    }
  }

  sendLog('success', `⬇️ 自动抓取完成`, `${fetched.length} 条成功 / ${failedUrls.size} 条失败`);
  searchResult._fetched = fetched;
  searchResult._fetched_count = fetched.length;
  return result;
}

/** 构建搜索响应（格式化文本 + 结构化 JSON） */
function buildSearchResponse(
  results: Array<{
    title: string;
    url: string;
    snippet: string;
    engine: string;
    weight?: number;
    reachable?: boolean;
    _score?: number;
    _enhanced?: boolean;
  }>,
  maxResults: number,
  fromCache: boolean,
  engineStats?: Record<string, string>,
  query?: string,
): ToolResult {
  const sliced = results.slice(0, maxResults);

  // 格式化文本（保持向后兼容）
  const now = new Date();
  const dateStr = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;
  let formatted = `[当前日期: ${dateStr}（搜索时的实时日期）]`;
  if (fromCache) formatted += ` [缓存]`;
  formatted += `\n\n`;

  if (engineStats) {
    const statsStr = Object.entries(engineStats)
      .map(([k, v]) => `${k}: ${v}`)
      .join(' | ');
    formatted += `[引擎状态: ${statsStr}]\n\n`;
  }

  formatted += sliced
    .map((r, i) => {
      const marks: string[] = [];
      if (r.reachable === false) marks.push('⚠️可能不可达');
      if (r._score !== undefined) marks.push(`${r._score}分`);
      if (r._enhanced) marks.push('📝增强摘要');
      const markStr = marks.length > 0 ? ` [${marks.join(' ')}]` : '';
      return `[${i + 1}] ${r.title}${markStr}\n    URL: ${r.url}\n    ${r.snippet}`;
    })
    .join('\n\n');

  // 结构化 JSON（新增）
  const structured = sliced.map((r, i) => ({
    index: i + 1,
    title: r.title,
    url: r.url,
    snippet: r.snippet,
    engine: r.engine,
    reachable: r.reachable,
    ...(r._score !== undefined && { score: r._score }),
    ...(r._enhanced && { enhanced_snippet: true }),
  }));

  return {
    success: true,
    query: query || '',
    results: sliced,
    total: sliced.length,
    formatted,
    structured,
    from_cache: fromCache,
    engine_stats: engineStats || {},
  };
}

/** 解析百度 HTML 搜索结果 */
function parseBaiduResults(html: string, maxResults: number): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  // 百度结果块：<div class="result" ...> 或 <div class="result-op" ...>
  // 标题：<h3 class="t"> 内的 <a href="...">title</a>
  // 摘要：<div class="c-abstract">...</div>
  const blockRegex = /<div class="result[^"]*"[^>]*>([\s\S]*?)(?=<div class="result|<div id="content_right|$)/gi;
  let blockMatch;

  while ((blockMatch = blockRegex.exec(html)) !== null && results.length < maxResults) {
    const block = blockMatch[1];

    // 提取标题和 URL
    const titleMatch = block.match(
      /<h3[^>]*class="[^"]*t[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/,
    );
    if (!titleMatch) continue;

    let url = titleMatch[1].trim();
    const title = decodeHTML(titleMatch[2].replace(/<[^>]+>/g, '').trim());

    // 百度有时使用 data-url 属性
    if (!/^https?:\/\//i.test(url)) {
      const dataUrlMatch = block.match(/data-url="(https?:\/\/[^"]*)"/);
      if (dataUrlMatch) url = decodeHTML(dataUrlMatch[1]);
    }

    // 提取摘要
    const snippetMatch =
      block.match(/<div class="c-abstract"[^>]*>([\s\S]*?)<\/div>/) ||
      block.match(/<span class="content-right_[^"]*"[^>]*>([\s\S]*?)<\/span>/);
    const snippet = snippetMatch ? decodeHTML(snippetMatch[1].replace(/<[^>]+>/g, '').trim()) : '';

    if (title) {
      results.push({ title, url: url.startsWith('http') ? url : `https://www.baidu.com${url}`, snippet });
    }
  }

  return results;
}

/** 解析搜狗 HTML 搜索结果 */
function parseSogouResults(html: string, maxResults: number): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  // 搜狗结果块：<div class="vrwrap"> 或 <div class="rb">
  const blockRegex =
    /<div[^>]*class="[^"]*(?:vrwrap|rb)[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*(?:vrwrap|rb)[^"]*"|<div[^>]*id="pagebar|$)/gi;
  let blockMatch;

  while ((blockMatch = blockRegex.exec(html)) !== null && results.length < maxResults) {
    const block = blockMatch[1];

    // 提取标题和 URL：<a href="..." ...>标题</a>
    const linkMatch = block.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    let url = decodeHTML(linkMatch[1].trim());
    const title = decodeHTML(linkMatch[2].replace(/<[^>]+>/g, '').trim());
    if (url.startsWith('/')) url = `https://www.sogou.com${url}`;

    // 跳过搜狗自身链接，但保留 /link?url= 跳转结果（与 360 一致，由 safe-http 逐跳校验）
    if (!/^https?:\/\//i.test(url)) continue;
    if ((url.includes('sogou.com') || url.includes('sogo.com')) && !url.includes('/link')) continue;

    // 提取摘要：<p class="star-wiki"> 或 <div class="space-txt"> 或 <p class="str_info">
    const snippetMatch =
      block.match(/<p[^>]*class="[^"]*star-wiki[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ||
      block.match(/<div[^>]*class="[^"]*space-txt[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
      block.match(/<p[^>]*class="[^"]*str_info[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = snippetMatch ? decodeHTML(snippetMatch[1].replace(/<[^>]+>/g, '').trim()) : '';

    if (title && url.startsWith('http')) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

/** 解析 360 搜索 HTML 搜索结果 */
function parse360Results(html: string, maxResults: number): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  // 360 结果块：<li class="res-list"> 或 <div class="result">
  const blockRegex =
    /<(?:li[^>]*class="[^"]*res-list[^"]*"|div[^>]*class="[^"]*result[^"]*")[^>]*>([\s\S]*?)(?=<(?:li[^>]*class="[^"]*res-list|div[^>]*class="[^"]*result)|<\/ul>|<\/div>\s*<\/div>\s*$)/gi;
  let blockMatch;

  while ((blockMatch = blockRegex.exec(html)) !== null && results.length < maxResults) {
    const block = blockMatch[1];

    // 提取标题和 URL
    const linkMatch = block.match(/<a[^>]*href="(https?:\/\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    const url = decodeHTML(linkMatch[1].trim());
    const title = decodeHTML(linkMatch[2].replace(/<[^>]+>/g, '').trim());

    // 跳过 360 自身链接
    if (url.includes('so.com') && !url.includes('www.so.com/link')) continue;

    // 提取摘要：<p class="res-desc"> 或 <div class="res-rich"> 或 <p class="res-summary">
    const snippetMatch =
      block.match(/<p[^>]*class="[^"]*res-desc[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ||
      block.match(/<div[^>]*class="[^"]*res-rich[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
      block.match(/<p[^>]*class="[^"]*res-summary[^"]*"[^>]*>([\s\S]*?)<\/p>/i) ||
      block.match(/<dd[^>]*>([\s\S]*?)<\/dd>/i);
    const snippet = snippetMatch ? decodeHTML(snippetMatch[1].replace(/<[^>]+>/g, '').trim()) : '';

    if (title && url.startsWith('http')) {
      results.push({ title, url, snippet });
    }
  }

  return results;
}

/** 解析 Bing HTML 搜索结果 */
function parseBingResults(html: string, maxResults: number): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];

  // 匹配 <li ... class="... b_algo ..."> 块（兼容多余 class/属性顺序）
  const blockRegex = /<li[^>]*\bclass="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let blockMatch;

  while ((blockMatch = blockRegex.exec(html)) !== null && results.length < maxResults) {
    const block = blockMatch[1];

    const titleMatch = block.match(/<a[^>]*href="(https?:\/\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/);
    const snippetMatch =
      block.match(/<p[^>]*>([\s\S]*?)<\/p>/) || block.match(/<div class="b_caption"[^>]*>([\s\S]*?)<\/div>/);

    if (titleMatch) {
      const url = decodeHTML(titleMatch[1].trim());
      const title = decodeHTML(titleMatch[2].replace(/<[^>]+>/g, '').trim());
      const snippet = snippetMatch ? decodeHTML(snippetMatch[1].replace(/<[^>]+>/g, '').trim()) : '';

      if (title && url.startsWith('http')) {
        results.push({ title, url, snippet });
      }
    }
  }

  return results;
}

/** 简单 HTML 实体解码（用于搜索结果解析） */
function decodeHTML(text: string): string {
  return decodeHTMLEntities(text);
}

// download_file / compress 已迁移至 tools/system.ts

// 0.18.0 内置工具说明请见 src/renderer/services/tool-registry.ts
