/**
 * Path Policy — 路径边界的单一权威实现（主进程 / 渲染进程共用）。
 *
 * 关键约束：
 * - 必须按路径分段比较，不能使用裸 `startsWith`（否则 /ws-evil 会被当成 /ws）。
 * - 相对路径先相对工作空间解析，再判断是否越界。
 * - Windows 盘符/路径大小写不敏感，POSIX 大小写敏感。
 * - 不在 shared 层依赖 node:path，避免渲染进程打包问题。
 */

export interface PathPolicyOptions {
  /** 不传时按路径形态推断：含盘符或反斜杠视为 Windows 语义 */
  caseInsensitive?: boolean;
  /** 可选家目录，用于识别 `~` 是否在工作空间内 */
  homeDir?: string;
  /** 可选平台标识，用于系统目录预检 */
  platform?: string;
}

export interface ToolPathArg {
  /** 参数路径，例如 `path`、`paths[0]`、`destination` */
  field: string;
  value: string;
}

const TOOL_PATH_FIELDS: Record<string, Array<{ field: string; array?: boolean }>> = {
  read_file: [{ field: 'path' }, { field: 'paths', array: true }],
  write_file: [{ field: 'path' }],
  edit_file: [{ field: 'path' }],
  delete_file: [{ field: 'path' }, { field: 'paths', array: true }],
  list_directory: [{ field: 'path' }],
  search_files: [{ field: 'path' }],
  compress: [{ field: 'path' }, { field: 'destination' }],
  file_transfer: [{ field: 'source' }, { field: 'destination' }],
  download_file: [{ field: 'destination' }],
  diff: [{ field: 'path1' }, { field: 'path2' }],
  git: [{ field: 'path' }, { field: 'destination' }],
  run_command: [{ field: 'cwd' }],
};

function looksWindows(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.includes('\\') || value.startsWith('\\\\');
}

function shouldIgnoreCase(paths: string[], opts: PathPolicyOptions): boolean {
  if (typeof opts.caseInsensitive === 'boolean') return opts.caseInsensitive;
  return paths.some(looksWindows);
}

/**
 * 词法规范化：统一分隔符、折叠 `.`/`..`、去掉尾部斜杠。
 * 不做 realpath（shared 层无文件系统访问），realpath 由主进程负责。
 */
export function normalizePath(input: string): string {
  if (!input) return '';
  let value = String(input).replace(/\\/g, '/');

  // UNC 路径保留双斜杠前缀
  const unc = value.startsWith('//');
  const driveMatch = /^([A-Za-z]):/.exec(value);
  const drive = driveMatch ? driveMatch[1].toLowerCase() : '';
  let rest = drive ? value.slice(2) : value;
  if (unc) rest = value;

  const absolute = unc || rest.startsWith('/');
  const stack: string[] = [];
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop();
      else if (!absolute) stack.push('..');
      continue;
    }
    stack.push(segment);
  }

  const joined = stack.join('/');
  if (drive) return `${drive}:/${joined}`.replace(/\/+$/, '/');
  if (unc) return `//${joined}`.replace(/\/+$/, '/');
  if (absolute) return `/${joined}`.replace(/\/+$/, '/') || '/';
  return joined || '.';
}

export function isAbsolutePath(input: string): boolean {
  if (!input) return false;
  return input.startsWith('/') || input.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(input);
}

/** 将 `~` 解析为家目录；无 homeDir 时保留原样（随后会被判定为越界）。 */
function expandHome(input: string, homeDir?: string): string {
  if (!homeDir) return input;
  if (input === '~') return homeDir;
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return `${homeDir.replace(/[\\/]+$/, '')}/${input.slice(2)}`;
  }
  return input;
}

/** 相对路径按工作空间解析；绝对路径保持绝对。 */
export function resolveAgainstWorkspace(workspaceDir: string, input: string, opts: PathPolicyOptions = {}): string {
  const expanded = expandHome(String(input), opts.homeDir);
  if (isAbsolutePath(expanded)) return normalizePath(expanded);
  if (!workspaceDir) return normalizePath(expanded);
  return normalizePath(`${workspaceDir.replace(/[\\/]+$/, '')}/${expanded}`);
}

/** 判断 target 是否位于 root 之内（含 root 本身）。 */
export function isPathInside(root: string, target: string, opts: PathPolicyOptions = {}): boolean {
  if (!root || !target) return false;
  const caseInsensitive = shouldIgnoreCase([root, target], opts);
  let normalizedRoot = normalizePath(root);
  let normalizedTarget = normalizePath(target);
  if (!normalizedRoot || !normalizedTarget) return false;

  if (caseInsensitive) {
    normalizedRoot = normalizedRoot.toLowerCase();
    normalizedTarget = normalizedTarget.toLowerCase();
  }

  if (normalizedRoot === '/') return normalizedTarget.startsWith('/');
  if (normalizedRoot === normalizedTarget) return true;
  return normalizedTarget.startsWith(`${normalizedRoot}/`);
}

/** 收集一个工具调用里所有需要边界校验的路径参数。 */
export function collectToolPathArgs(toolName: string, args: Record<string, unknown>): ToolPathArg[] {
  const fields = TOOL_PATH_FIELDS[toolName];
  if (!fields || !args || typeof args !== 'object') return [];

  const result: ToolPathArg[] = [];
  for (const { field, array } of fields) {
    const value = args[field];
    if (array && Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item === 'string' && item.length > 0) {
          result.push({ field: `${field}[${index}]`, value: item });
        }
      });
    } else if (typeof value === 'string' && value.length > 0) {
      result.push({ field, value });
    }
  }
  return result;
}

/** 读取 `path` / `paths[0]` 形式的参数值。 */
export function getToolPathArg(args: Record<string, unknown>, field: string): unknown {
  const arrayMatch = /^([A-Za-z0-9_]+)\[(\d+)\]$/.exec(field);
  if (!arrayMatch) return args[field];
  const list = args[arrayMatch[1]];
  if (!Array.isArray(list)) return undefined;
  return list[Number(arrayMatch[2])];
}

/** 写回 `path` / `paths[0]` 形式的参数值。 */
export function setToolPathArg(args: Record<string, unknown>, field: string, value: string): boolean {
  const arrayMatch = /^([A-Za-z0-9_]+)\[(\d+)\]$/.exec(field);
  if (!arrayMatch) {
    if (!(field in args)) return false;
    args[field] = value;
    return true;
  }
  const list = args[arrayMatch[1]];
  if (!Array.isArray(list)) return false;
  list[Number(arrayMatch[2])] = value;
  return true;
}

/** 常见系统目录（用于删除等破坏性操作的渲染进程预检；主进程仍是最终权威）。 */
export function isObviousSystemPath(input: string, platform?: string): boolean {
  const value = normalizePath(input).toLowerCase();
  const win = platform === 'win32' || /^[a-z]:\//.test(value);
  const roots = win
    ? ['c:/windows', 'c:/program files', 'c:/program files (x86)', 'c:/programdata', 'c:/system volume information']
    : ['/etc', '/sys', '/proc', '/dev', '/boot', '/bin', '/sbin', '/usr', '/var', '/root'];
  return roots.some((root) => value === root || value.startsWith(`${root}/`));
}

export interface ToolPathValidation {
  field: string;
  value: string;
  normalized: string;
  reason?: string;
}

/**
 * 校验一个工具调用的所有路径参数。
 * 返回每一项的规范化结果；`ok=false` 时调用方应拒绝整个工具调用。
 */
export function validateToolPathArgs(
  toolName: string,
  args: Record<string, unknown>,
  workspaceDir: string,
  opts: PathPolicyOptions = {},
): { ok: boolean; paths: ToolPathValidation[]; reason?: string } {
  const entries = collectToolPathArgs(toolName, args);
  if (entries.length === 0) return { ok: true, paths: [] };

  const paths: ToolPathValidation[] = [];
  for (const entry of entries) {
    const normalized = workspaceDir
      ? resolveAgainstWorkspace(workspaceDir, entry.value, opts)
      : normalizePath(entry.value);

    if (workspaceDir && !isPathInside(workspaceDir, normalized, opts)) {
      return {
        ok: false,
        paths,
        reason: `路径 "${entry.value}" 不在工作空间 "${workspaceDir}" 范围内`,
      };
    }
    if (isObviousSystemPath(normalized, opts.platform as string | undefined)) {
      return {
        ok: false,
        paths,
        reason: `禁止访问系统目录: ${entry.value}`,
      };
    }
    paths.push({ field: entry.field, value: entry.value, normalized });
  }

  return { ok: true, paths };
}
