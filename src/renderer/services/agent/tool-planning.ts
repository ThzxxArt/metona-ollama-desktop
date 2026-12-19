/**
 * 工具调度辅助：超时、路径依赖、参数前置校验、缓存与去重。
 */

import { state } from '../../state/state.js';
import { executeTool } from '../tool-registry.js';
import { logInfo } from '../log-service.js';
import { stableStringify } from '../../utils/utils.js';
import { getWorkspaceDirPath } from '../workspace-state.js';
import { isPathInside, normalizePath, resolveAgainstWorkspace } from '../../../shared/security/path-policy.js';
import type { ToolCall, ToolResult } from '../../types.js';

export const SIDE_EFFECT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'delete_file',
  'file_transfer',
  'download_file',
  'run_command',
  'git',
  'compress',
  'browser',
  // 子代理可能执行写操作，且耗时不可预测；不能命中缓存或同轮去重。
  'spawn_task',
]);

const TOOL_TIMEOUT_MAP: Record<
  string,
  { base: number; grade: 'fast' | 'medium' | 'slow' | 'long'; description: string }
> = {
  memory: { base: 30_000, grade: 'slow', description: '记忆操作（含语义检索 / embedding）' },
  session: { base: 5_000, grade: 'fast', description: '会话读取' },
  list_directory: { base: 10_000, grade: 'medium', description: '列目录' },
  delete_file: { base: 10_000, grade: 'medium', description: '删除文件' },
  write_file: { base: 15_000, grade: 'medium', description: '写入文件' },
  edit_file: { base: 15_000, grade: 'medium', description: '编辑文件' },
  file_transfer: { base: 15_000, grade: 'medium', description: '复制/移动文件' },
  web_search: { base: 900_000, grade: 'slow', description: '网页搜索' },
  git: { base: 30_000, grade: 'medium', description: 'Git 操作' },
  read_file: { base: 60_000, grade: 'slow', description: '读取文件' },
  search_files: { base: 60_000, grade: 'slow', description: '搜索文件' },
  web_fetch: { base: 900_000, grade: 'long', description: '网页抓取' },
  compress: { base: 60_000, grade: 'slow', description: '压缩' },
  browser: { base: 60_000, grade: 'slow', description: '浏览器控制' },
  download_file: { base: 900_000, grade: 'long', description: '下载文件' },
  spawn_task: { base: 315_000, grade: 'long', description: '子代理委派（跟随 subAgentTimeout）' },
  default: { base: 60_000, grade: 'medium', description: '默认工具' },
};

/** 子代理自身超时后留出的回传余量。 */
const SUB_AGENT_TIMEOUT_MARGIN_MS = 15_000;

const MEMORY_MUTATING_ACTIONS = new Set(['add', 'replace', 'update', 'remove', 'remove_batch']);

/** 记忆写操作（add/replace/update/remove/remove_batch）不参与工具结果缓存与重试复用。 */
export function isMemoryMutationAction(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName !== 'memory') return false;
  return MEMORY_MUTATING_ACTIONS.has(String(args?.action || '').toLowerCase());
}

/** 工具调用是否允许命中/写入同轮缓存。 */
export function isCacheableToolCall(toolName: string, args: Record<string, unknown>): boolean {
  return !SIDE_EFFECT_TOOLS.has(toolName) && !isMemoryMutationAction(toolName, args);
}

export function getAdjustedToolTimeout(toolName: string, args: Record<string, unknown>): number {
  const config = TOOL_TIMEOUT_MAP[toolName] ?? TOOL_TIMEOUT_MAP.default;
  let timeout = config.base;

  const NETWORK_TOOLS = ['web_search', 'web_fetch', 'download_file'];
  if (NETWORK_TOOLS.includes(toolName)) {
    const userHttpTimeout = state.get<number>('httpTimeout', 900_000);
    if (userHttpTimeout === 0) timeout = 0;
    else timeout = Math.max(timeout, userHttpTimeout);
  }

  if (toolName === 'run_command') {
    // 0 = 不设工具级超时（默认）；由 Agent 看门狗与用户停止兜底。
    const commandTimeout = state.get<number>('commandTimeout', 0);
    timeout = commandTimeout > 0 ? commandTimeout : 0;
  }

  if (toolName === 'spawn_task') {
    // 子代理内部先超时并返回 partial 结果；工具层只做返回余量后的兜底。
    const subAgentTimeout = state.get<number>('subAgentTimeout', 300_000);
    timeout = subAgentTimeout > 0 ? subAgentTimeout + SUB_AGENT_TIMEOUT_MARGIN_MS : 0;
  }

  if (timeout > 0 && toolName === 'web_fetch' && args.url) {
    const url = String(args.url);
    if (url.includes('youtube') || url.includes('video') || url.includes('mp4')) {
      timeout = Math.max(timeout, 90_000);
    }
  }

  if (toolName === 'write_file' && args.content) {
    if (String(args.content).length > 100_000) timeout = 30_000;
  }

  return timeout;
}

function killToolSubprocess(toolName: string): void {
  if (toolName !== 'run_command') return;
  try {
    void window.metonaDesktop?.workspace?.cmdKill?.();
  } catch {
    /* 终止失败不阻塞超时返回 */
  }
}

export async function executeToolWithTimeout(
  toolName: string,
  args: Record<string, unknown>,
  abortSignal?: AbortSignal,
): Promise<ToolResult> {
  const timeoutMs = getAdjustedToolTimeout(toolName, args);

  if (abortSignal?.aborted) {
    killToolSubprocess(toolName);
    return { success: false, error: '用户中止' };
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onExternalAbort: (() => void) | null = null;

  return new Promise<ToolResult>((resolve) => {
    let settled = false;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (abortSignal && onExternalAbort) abortSignal.removeEventListener('abort', onExternalAbort);
    };

    const settle = (result: ToolResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        killToolSubprocess(toolName);
        settle({
          success: false,
          error: `工具 ${toolName} 执行超时 (${timeoutMs / 1000}s)，请尝试拆分任务或优化参数`,
        });
      }, timeoutMs);
    }

    if (abortSignal) {
      onExternalAbort = () => {
        killToolSubprocess(toolName);
        settle({ success: false, error: '用户中止' });
      };
      abortSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    executeTool(toolName, args)
      .then((result) => settle(result))
      .catch((err) => settle({ success: false, error: (err as Error)?.message || String(err) }));
  });
}

export function hasPathDependency(call: ToolCall, prevBatch: ToolCall[]): boolean {
  const ownsUnknownWorkspaceImpact = (candidate: ToolCall): boolean => {
    const name = candidate.function.name;
    if (name === 'run_command') return true;
    return name === 'git' && affectsWorkspace('git', candidate.function.arguments || {});
  };
  // 命令执行与写类 git 操作可能读/写任意工作区路径，无法从参数精确推断；始终独占批次串行。
  if (ownsUnknownWorkspaceImpact(call)) {
    if (prevBatch.length > 0) {
      logInfo(`R27: 串行化(独占批次): ${call.function.name} 排在 ${prevBatch.length} 个工具之后`);
      return true;
    }
  }
  const callWritePaths = extractWritePaths(call);
  const callReadPaths = extractReadPaths(call);

  for (const prev of prevBatch) {
    if (ownsUnknownWorkspaceImpact(prev)) {
      logInfo(`R27: 串行化(独占批次): ${call.function.name} 等待 ${prev.function.name}`);
      return true;
    }
    const prevWritePaths = extractWritePaths(prev);
    const prevAffectedPaths = extractAffectedPaths(prev);

    if (anyPathConflict(callWritePaths, prevWritePaths)) {
      logInfo(`R27: 串行化(写-写): ${prev.function.name} → ${call.function.name}`);
      return true;
    }
    if (anyPathConflict(callWritePaths, prevAffectedPaths)) {
      logInfo(`R27: 串行化(读-写): ${prev.function.name} → ${call.function.name}`);
      return true;
    }
    if (anyPathConflict(callReadPaths, prevWritePaths)) {
      logInfo(`R27: 串行化(写-读): ${prev.function.name} → ${call.function.name}`);
      return true;
    }
    if (call.function.name === 'run_command' && prevWritePaths.length > 0) {
      const cmdCwd = String(call.function.arguments?.cwd || '');
      if (cmdCwd && anyPathConflict([cmdCwd], prevWritePaths)) {
        logInfo(`R27: 串行化(命令依赖): ${prev.function.name} → run_command(${cmdCwd})`);
        return true;
      }
    }
  }
  return false;
}

function anyPathConflict(a: string[], b: string[]): boolean {
  for (const left of a) {
    for (const right of b) {
      if (pathsConflict(left, right)) return true;
    }
  }
  return false;
}

function getStringPaths(value: unknown): string[] {
  if (typeof value === 'string' && value.trim()) return [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  return [];
}

function extractReadPaths(call: ToolCall): string[] {
  const args = call.function.arguments;
  switch (call.function.name) {
    case 'read_file':
      return [...getStringPaths(args.path), ...getStringPaths(args.paths)];
    case 'list_directory':
    case 'search_files':
      return getStringPaths(args.path);
    case 'diff':
      return [...getStringPaths(args.path1), ...getStringPaths(args.path2)];
    default:
      return [];
  }
}

function extractWritePaths(call: ToolCall): string[] {
  const args = call.function.arguments;
  switch (call.function.name) {
    case 'write_file':
    case 'edit_file':
      return getStringPaths(args.path);
    case 'delete_file':
      return [...getStringPaths(args.path), ...getStringPaths(args.paths)];
    case 'file_transfer':
      return [...getStringPaths(args.destination), ...getStringPaths(args.source)];
    case 'download_file':
      return getStringPaths(args.destination);
    case 'compress':
      return [...getStringPaths(args.destination), ...getStringPaths(args.path)];
    default:
      return [];
  }
}

function extractAffectedPaths(call: ToolCall): string[] {
  const args = call.function.arguments;
  switch (call.function.name) {
    case 'read_file':
      return [...getStringPaths(args.path), ...getStringPaths(args.paths)];
    case 'write_file':
    case 'edit_file':
      return getStringPaths(args.path);
    case 'delete_file':
      return [...getStringPaths(args.path), ...getStringPaths(args.paths)];
    case 'list_directory':
    case 'search_files':
      return getStringPaths(args.path);
    case 'diff':
      return [...getStringPaths(args.path1), ...getStringPaths(args.path2)];
    case 'file_transfer':
      return getStringPaths(args.source);
    case 'compress':
      return getStringPaths(args.path);
    default:
      return [];
  }
}

export function pathsConflict(a: string, b: string): boolean {
  if (!a || !b) return false;
  const workspaceDir = getWorkspaceDirPath();
  const left = workspaceDir ? resolveAgainstWorkspace(workspaceDir, a) : normalizePath(a);
  const right = workspaceDir ? resolveAgainstWorkspace(workspaceDir, b) : normalizePath(b);
  if (!left || !right) return false;
  const platform = typeof window !== 'undefined' ? window.metonaDesktop?.sys?.platform : undefined;
  const opts = platform && /win/i.test(platform) ? { caseInsensitive: true } : {};
  // 双向包含判断，自动按路径分段比较并处理 Windows 大小写/分隔符差异。
  return isPathInside(left, right, opts) || isPathInside(right, left, opts);
}

export function validateToolArgsQuick(toolName: string, args: Record<string, unknown>): string | null {
  const getString = (key: string): string | null => {
    const v = args[key];
    if (typeof v === 'string' && v.trim().length > 0) return v;
    return null;
  };
  switch (toolName) {
    case 'read_file':
      if (!getString('path') && !(Array.isArray(args.paths) && args.paths.length > 0)) {
        return 'read_file 需要 path 或非空 paths 参数';
      }
      break;
    case 'write_file':
    case 'compress':
      if (!getString('path')) return `${toolName} 缺少有效的 path 参数`;
      break;
    case 'delete_file':
      if (!getString('path') && !(Array.isArray(args.paths) && args.paths.length > 0)) {
        return 'delete_file 需要 path 或非空 paths 参数';
      }
      break;
    case 'list_directory':
      if (!getString('path')) return 'list_directory 缺少 path 参数';
      break;
    case 'search_files':
      if (!getString('query')) return 'search_files 缺少有效的 query 参数';
      if (!getString('path')) return 'search_files 缺少 path 参数';
      break;
    case 'web_fetch':
      if (!args.url || typeof args.url !== 'string' || !/^https?:\/\//.test(args.url as string)) {
        return 'web_fetch 的 url 参数无效（需以 http:// 或 https:// 开头）';
      }
      break;
    case 'web_search':
      if (!getString('query')) return 'web_search 缺少有效的 query 参数';
      break;
    case 'run_command':
      if (!getString('command')) return 'run_command 缺少有效的 command 参数';
      break;
    case 'file_transfer':
      if (args.operation !== 'copy' && args.operation !== 'move') {
        return 'file_transfer 的 operation 必须为 copy 或 move';
      }
      if (!getString('source')) return 'file_transfer 缺少 source 参数';
      if (!getString('destination')) return 'file_transfer 缺少 destination 参数';
      break;
    case 'browser':
      if (!getString('action')) return 'browser 缺少 action 参数';
      break;
    case 'session':
      if (args.action !== 'list' && args.action !== 'read') return 'session 的 action 必须为 list 或 read';
      if (args.action === 'read' && !getString('session_id')) return 'session read 缺少 session_id 参数';
      break;
    case 'edit_file':
      if (!getString('path')) return 'edit_file 缺少 path 参数';
      if (args.old_text === undefined || args.old_text === null) return 'edit_file 缺少 old_text 参数';
      if (typeof args.old_text === 'string' && args.old_text.trim().length === 0) {
        return 'edit_file 的 old_text 不能为空或纯空白';
      }
      if (args.new_text === undefined || args.new_text === null) return 'edit_file 缺少 new_text 参数';
      break;
  }
  return null;
}

const MAX_TOOL_CACHE_SIZE = 100;
const toolResultCache = new Map<string, { result: ToolResult; timestamp: number }>();

/** 会被工作区写操作影响的缓存工具。 */
const PATH_CACHE_TOOLS = new Set(['read_file', 'list_directory', 'search_files', 'diff', 'git']);

const WORKSPACE_MUTATING_TOOLS = new Set([
  'write_file',
  'edit_file',
  'delete_file',
  'file_transfer',
  'download_file',
  'compress',
  'run_command',
  // 子代理可能写工作区，成功后应让 main agent 的路径缓存失效。
  'spawn_task',
]);

/**
 * 该工具成功后是否可能改变工作区内容。
 * git 的 status/diff/log 是只读动作，不触发失效。
 */
export function affectsWorkspace(toolName: string, args: Record<string, unknown>): boolean {
  if (WORKSPACE_MUTATING_TOOLS.has(toolName)) return true;
  if (toolName === 'git') {
    const action = String(args?.action || '').toLowerCase();
    return !['status', 'diff', 'log'].includes(action);
  }
  return false;
}

/** 工作区变化后清理路径相关缓存，避免写后读到旧内容。返回清理条数。 */
export function invalidatePathCaches(): number {
  let removed = 0;
  for (const key of toolResultCache.keys()) {
    const sep = key.indexOf('::');
    const toolName = sep >= 0 ? key.slice(0, sep) : key;
    if (PATH_CACHE_TOOLS.has(toolName)) {
      toolResultCache.delete(key);
      removed++;
    }
  }
  return removed;
}

/** 记忆内容写入后清理 memory 工具结果缓存，避免 read_all/search 返回旧快照。 */
export function invalidateMemoryToolCaches(): number {
  let removed = 0;
  for (const key of toolResultCache.keys()) {
    if (key.startsWith('memory::')) {
      toolResultCache.delete(key);
      removed++;
    }
  }
  return removed;
}

export function setToolCache(key: string, entry: { result: ToolResult; timestamp: number }): void {
  if (toolResultCache.has(key)) toolResultCache.delete(key);
  toolResultCache.set(key, entry);
  if (toolResultCache.size > MAX_TOOL_CACHE_SIZE) {
    const oldestKey = toolResultCache.keys().next().value;
    if (oldestKey !== undefined) toolResultCache.delete(oldestKey);
  }
}

export function getToolCache(key: string): { result: ToolResult; timestamp: number } | undefined {
  const entry = toolResultCache.get(key);
  if (entry) {
    toolResultCache.delete(key);
    toolResultCache.set(key, entry);
  }
  return entry;
}

export function clearToolCache(): void {
  toolResultCache.clear();
}

export function deleteToolCache(key: string): void {
  toolResultCache.delete(key);
}

const CACHE_TTL_MAP: Record<string, number> = {
  web_search: 5 * 60_000,
  web_fetch: 10 * 60_000,
  read_file: 30 * 60_000,
  list_directory: 2 * 60_000,
  search_files: 2 * 60_000,
  browser: 60_000,
  git: 30_000,
  session: 60_000,
  memory: 10_000,
  default: 60_000,
};

export function isCacheValid(toolName: string, timestamp: number): boolean {
  const ttl = CACHE_TTL_MAP[toolName] ?? CACHE_TTL_MAP.default;
  if (!isFinite(ttl)) return true;
  return Date.now() - timestamp < ttl;
}

export function getToolCacheKey(name: string, args: Record<string, unknown>): string {
  try {
    return name + '::' + stableStringify(args);
  } catch {
    return name + '::' + String(args);
  }
}

export function isDuplicateCall(call: ToolCall, allCalls: ToolCall[]): boolean {
  const callKey = getToolCacheKey(call.function.name, call.function.arguments);
  let count = 0;
  for (const prev of allCalls) {
    if (getToolCacheKey(prev.function.name, prev.function.arguments) === callKey) {
      count++;
      if (count > 1) return true;
    }
  }
  return false;
}
