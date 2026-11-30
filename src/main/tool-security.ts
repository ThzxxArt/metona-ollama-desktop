/**
 * Tool Security - 安全检查模块
 * 路径白名单/黑名单、命令过滤、路径遍历检测
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { checkCommandAllowed as checkCommandPolicy, type CommandPolicyContext } from '../shared/security/command-policy.js';
import { isPathInside } from '../shared/security/path-policy.js';

const HOME = os.homedir();

/**
 * 解析路径的真实位置，阻止通过符号链接逃逸白名单/黑名单。
 * 目标文件可能尚不存在，因此向上查找最近存在的父目录，再拼回剩余部分。
 */
function canonicalizePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  let current = resolved;
  const tail: string[] = [];
  while (true) {
    try {
      const real = fs.realpathSync.native(current);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/** 默认允许的目录（可通过设置覆盖） */
let allowedDirs: string[] = [
  HOME,
  path.join(HOME, 'Desktop'),
  path.join(HOME, 'Documents'),
  path.join(HOME, 'Downloads'),
  path.join(HOME, 'Projects'),
  path.join(HOME, 'projects'),
  '/tmp',
];

/** 永久禁止的目录（系统目录 — 工作空间/白名单也不可豁免） */
const SYSTEM_BLOCKED_DIRS: string[] = [
  // Linux/macOS 系统目录
  '/etc', '/sys', '/proc', '/dev', '/boot', '/root',
  '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib',
  '/var/log', '/var/run', '/var/spool', '/var/mail',
  '/tmp/.X11-unix', '/tmp/.font-unix',
  // Windows 系统目录
  'C:\\Windows', 'C:\\Windows\\System32', 'C:\\Windows\\SysWOW64',
  'C:\\Windows\\System', 'C:\\Windows\\WinSxS',
  'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData',
];

/** 用户敏感目录（工具不可访问；但用户可自行选择其子目录作为工作空间） */
const USER_SENSITIVE_DIRS: string[] = [
  path.join(HOME, '.ssh'),
  path.join(HOME, '.gnupg'),
  path.join(HOME, '.aws'),
  path.join(HOME, '.azure'),
  path.join(HOME, '.config'),
  path.join(HOME, '.kube'),
  path.join(HOME, 'AppData'),
];

/** 完整黑名单 = 系统目录 + 用户敏感目录 */
const BLOCKED_DIRS: string[] = [...SYSTEM_BLOCKED_DIRS, ...USER_SENSITIVE_DIRS];

// 命令规则统一由 shared/security/command-policy.ts 维护，主进程不再保留第二份黑名单。

export interface CheckResult {
  ok: boolean;
  reason?: string;
}

/** 路径安全豁免列表：这些路径即使匹配 BLOCKED_DIRS 也放行（如 app 自己的工作空间） */
let blocklistExemptions: string[] = [];

/** 工作空间下受保护的文件名：任何工具都禁止直接读写，只能通过专用通道访问 */
const BLOCKED_FILES = new Set(['MEMORY.md']);

/**
 * 工作空间下禁止写入（但允许读取）的文件。
 * 这些文件定义 AI 的身份与行为；禁止工具写入是为了防止提示注入
 * 诱导 AI 改写自身人格文件实现持久化劫持，只能由用户手动编辑。
 */
const WRITE_PROTECTED_FILES = new Set(['SOUL.md', 'AGENTS.md', 'USER.md']);

/** 注册路径为安全豁免（不受 BLOCKED_DIRS 限制）。主要用于注册工作空间目录 */
export function addBlocklistExemptions(dirs: string[]): void {
  for (const d of dirs) {
    const resolved = canonicalizePath(d);
    if (!blocklistExemptions.includes(resolved)) {
      blocklistExemptions.push(resolved);
    }
  }
}

/** 移除路径豁免。切换工作空间时必须清理旧豁免，避免旧敏感目录继续可用。 */
export function removeBlocklistExemptions(dirs: string[]): void {
  for (const d of dirs) {
    const resolved = canonicalizePath(d);
    blocklistExemptions = blocklistExemptions.filter((exempt) => exempt !== resolved);
  }
}

/** 检查路径是否在豁免列表中（按路径分段，避免 /ws-evil 命中 /ws） */
function isBlocklistExempt(resolved: string): boolean {
  for (const exempt of blocklistExemptions) {
    if (isPathInside(exempt, resolved)) return true;
  }
  return false;
}

/** 检查文件是否在工作空间下且属于受保护文件（MEMORY.md 等） */
export function isBlockedFile(targetPath: string): boolean {
  try {
    const resolved = canonicalizePath(targetPath);
    const basename = path.basename(resolved);
    if (!BLOCKED_FILES.has(basename)) return false;
    // 只保护工作空间下的 MEMORY.md（其他目录下的同名文件不保护）
    for (const exempt of blocklistExemptions) {
      if (isPathInside(exempt, resolved)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** 检查文件是否在工作空间下且属于写保护文件（SOUL/AGENTS/USER.md，可读不可写） */
function isWriteProtectedFile(targetPath: string): boolean {
  try {
    const resolved = canonicalizePath(targetPath);
    const basename = path.basename(resolved);
    if (!WRITE_PROTECTED_FILES.has(basename)) return false;
    for (const exempt of blocklistExemptions) {
      if (isPathInside(exempt, resolved)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/** 判断路径是否位于系统目录内（工作空间也不可豁免的硬红线） */
export function isSystemBlockedPath(targetPath: string): boolean {
  try {
    const resolved = canonicalizePath(targetPath);
    for (const blocked of SYSTEM_BLOCKED_DIRS) {
      if (isPathInside(blocked, resolved)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function checkPathAllowed(targetPath: string, operation: 'read' | 'write'): CheckResult {
  const resolved = canonicalizePath(targetPath);

  if (targetPath.split(path.sep).filter(s => s === '..').length > 5) {
    return { ok: false, reason: '路径遍历深度过大' };
  }

  // ── 文件级保护：MEMORY.md 等受保护文件禁止所有工具直接访问 ──
  if (isBlockedFile(resolved)) {
    const basename = path.basename(resolved);
    return { ok: false, reason: `禁止直接访问 ${basename}。此文件只能通过 memory 工具操作，其他任何工具都无权读写。` };
  }

  // ── 写保护：SOUL/AGENTS/USER.md 可读不可写（防提示注入持久化劫持） ──
  if (operation === 'write' && isWriteProtectedFile(resolved)) {
    const basename = path.basename(resolved);
    return { ok: false, reason: `禁止写入 ${basename}。此文件定义 AI 的身份与行为，为防止提示注入劫持，只能由用户手动编辑。` };
  }

  // ── 系统目录硬红线（工作空间豁免也不放行） ──
  if (isSystemBlockedPath(resolved)) {
    return { ok: false, reason: `禁止访问系统目录: ${resolved}` };
  }

  for (const blocked of BLOCKED_DIRS) {
    if (isPathInside(blocked, resolved)) {
      // 如果路径在安全豁免列表中（如 app 自己的工作空间），放行
      if (!isBlocklistExempt(resolved)) {
        return { ok: false, reason: `禁止访问受保护路径: ${blocked}` };
      }
    }
  }

  if (operation === 'write') {
    // 允许写入的目录：allowedDirs 白名单 + 黑名单豁免目录（工作空间等）
    const inAllowedDir = allowedDirs.some(dir => isPathInside(dir, resolved)) || isBlocklistExempt(resolved);
    if (!inAllowedDir) {
      return { ok: false, reason: `写操作被限制在允许的目录内。当前路径: ${resolved}` };
    }
  }

  return { ok: true };
}

export function checkCommandAllowed(command: string, ctx: CommandPolicyContext = {}): CheckResult {
  const check = checkCommandPolicy(command, {
    workspaceDir: ctx.workspaceDir,
    homeDir: ctx.homeDir ?? HOME,
    platform: ctx.platform ?? process.platform,
  });
  if (!check.ok) {
    return { ok: false, reason: check.reason || '命令被安全规则拦截' };
  }
  return { ok: true };
}

export function setAllowedDirs(dirs: string[]): void {
  // 黑名单目录不可通过白名单放行（静默过滤，防止安全边界被配置穿透）
  allowedDirs = dirs
    .map(d => canonicalizePath(d))
    .filter(dir => {
      for (const blocked of BLOCKED_DIRS) {
        if (isPathInside(blocked, dir)) {
          return false;
        }
      }
      return true;
    });
}

export function getAllowedDirs(): string[] {
  return [...allowedDirs];
}

export function getBlockedDirs(): string[] {
  return [...BLOCKED_DIRS];
}
