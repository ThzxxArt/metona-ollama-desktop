/**
 * Command Policy — 命令风险的单一权威实现。
 *
 * 设计要点：
 * - 不依赖 `includes('format')` 之类的裸子串匹配，避免 `npm run format` 误杀。
 * - 按 shell 分隔符拆段，取每段真正的命令词（支持 sudo/env/command/nohup 前缀）。
 * - 支持 `bash -c`、`cmd /c`、`xargs` 等嵌套命令，递归评估。
 * - 无法可靠解析时 fail-closed（按 high 处理），但不会把普通参数文本当成命令。
 */

export type CommandRisk = 'none' | 'medium' | 'high' | 'forbidden';

export interface CommandPolicyContext {
  workspaceDir?: string;
  homeDir?: string;
  platform?: 'win32' | 'linux' | 'darwin' | string;
}

export interface CommandPolicyResult {
  risk: CommandRisk;
  allowed: boolean;
  reason?: string;
  ruleId?: string;
}

interface Segment {
  text: string;
  /** 该段与上一段之间的连接符：;, &&, ||, |, &, newline, start */
  connector: string;
}

interface TokenizeResult {
  tokens: string[];
  ok: boolean;
}

const RISK_ORDER: Record<CommandRisk, number> = {
  none: 0,
  medium: 1,
  high: 2,
  forbidden: 3,
};

const SYSTEM_ROOTS_POSIX = [
  '/etc',
  '/sys',
  '/proc',
  '/dev',
  '/boot',
  '/bin',
  '/sbin',
  '/usr',
  '/var',
  '/root',
  '/home',
  '/opt',
  '/srv',
];

const SYSTEM_ROOTS_WIN = [
  'c:/windows',
  'c:/program files',
  'c:/program files (x86)',
  'c:/programdata',
  'c:/system volume information',
];

const FORBIDDEN_COMMANDS = new Set([
  'mkfs',
  'wipefs',
  'fdisk',
  'parted',
  'shutdown',
  'reboot',
  'poweroff',
  'halt',
  'useradd',
  'usermod',
  'userdel',
  'passwd',
  'diskpart',
  'bcdedit',
  'wmic',
  'rundll32',
  'icacls',
  'takeown',
  'cacls',
  'format',
  'eval',
]);

const SHELL_COMMANDS = new Set(['sh', 'bash', 'zsh', 'fish', 'powershell', 'pwsh', 'cmd', 'cmd.exe']);

function tokenize(input: string): TokenizeResult {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let hasContent = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      current += ch;
      escaped = false;
      hasContent = true;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      const next = input[i + 1];
      // 只对 shell 中有转义意义的字符消费反斜杠；Windows 路径的 \ 必须保留。
      if (next !== undefined && /[\s"'`\\$;|&]/.test(next)) {
        escaped = true;
        continue;
      }
      current += ch;
      hasContent = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      hasContent = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasContent = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasContent) {
        tokens.push(current);
        current = '';
        hasContent = false;
      }
      continue;
    }
    current += ch;
    hasContent = true;
  }

  if (escaped) current += '\\';
  if (hasContent) tokens.push(current);
  return { tokens, ok: quote === null };
}

/** 按 shell 优先级拆分命令段，保留连接符用于识别管道目标。 */
export function splitCommandSegments(command: string): Segment[] {
  const segments: Segment[] = [];
  let buffer = '';
  let connector = 'start';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  const flush = (nextConnector: string): void => {
    if (buffer.trim().length > 0) segments.push({ text: buffer.trim(), connector });
    buffer = '';
    connector = nextConnector;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      buffer += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      buffer += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      buffer += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buffer += ch;
      continue;
    }
    if (ch === '\n') {
      flush('newline');
      continue;
    }
    if (ch === ';') {
      flush(';');
      continue;
    }
    if (ch === '&') {
      if (command[i + 1] === '&') {
        flush('&&');
        i++;
      } else {
        flush('&');
      }
      continue;
    }
    if (ch === '|') {
      if (command[i + 1] === '|') {
        flush('||');
        i++;
      } else {
        flush('|');
      }
      continue;
    }
    buffer += ch;
  }
  flush('end');
  return segments;
}

function stripWindowsExtension(word: string): string {
  const base = word.split(/[\\/]/).pop()!;
  return base.toLowerCase().replace(/\.(exe|com|bat|cmd)$/i, '');
}

function commandWord(tokens: string[]): { word: string; index: number; rest: string[] } {
  let i = 0;
  // 跳过环境变量赋值
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;

  // 跳过包装器，支持 sudo -u user、env -i、command -- 等
  while (i < tokens.length) {
    const w = tokens[i].toLowerCase();
    if (w === 'sudo' || w === 'doas') {
      i++;
      while (i < tokens.length && tokens[i].startsWith('-')) {
        const flag = tokens[i];
        i++;
        if (['-u', '-g', '-p', '-C', '-h', '-U', '-r', '-t'].includes(flag) && i < tokens.length) i++;
      }
      continue;
    }
    if (w === 'env') {
      i++;
      while (i < tokens.length && (tokens[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]))) i++;
      continue;
    }
    if (w === 'command' || w === 'nohup' || w === 'time') {
      i++;
      while (i < tokens.length && tokens[i].startsWith('-')) i++;
      continue;
    }
    break;
  }

  const word = i < tokens.length ? tokens[i] : '';
  return { word, index: i, rest: tokens.slice(i + 1) };
}

function maxRisk(a: CommandRisk, b: CommandRisk): CommandRisk {
  return RISK_ORDER[b] > RISK_ORDER[a] ? b : a;
}

function normalizeTarget(value: string): string {
  const raw = value.replace(/\\/g, '/');
  if (raw === '/') return '/';
  return raw.replace(/\/+$/, '').toLowerCase();
}

function isDangerousRmTarget(target: string, ctx: CommandPolicyContext): boolean {
  const raw = target.trim();
  const clean = normalizeTarget(raw);
  if (!clean) return false;
  if (['/', '/*', '~', '~/', '$home', '${home}', '.', '..'].includes(clean)) return true;
  if (raw.startsWith('$HOME') || raw.startsWith('${HOME}') || raw.startsWith('~/')) return true;

  if (ctx.workspaceDir) {
    const ws = normalizeTarget(ctx.workspaceDir);
    if (ws && (clean === ws || clean === `${ws}/*`)) return true;
  }
  if (ctx.homeDir) {
    const home = normalizeTarget(ctx.homeDir);
    if (home && clean === home) return true;
  }

  const win = (ctx.platform ?? '').startsWith('win') || /^[a-z]:\//.test(clean);
  const roots = win ? SYSTEM_ROOTS_WIN : SYSTEM_ROOTS_POSIX;
  return roots.some((root) => clean === root || clean.startsWith(`${root}/`) || clean === `${root}/*`);
}

function hasAny(args: string[], values: string[]): boolean {
  return args.some((arg) => values.includes(arg.toLowerCase()));
}

function looksLikeSubcommand(args: string[], subcommands: string[]): boolean {
  return args.some((arg) => subcommands.includes(arg.toLowerCase().replace(/^\/|-/g, '')));
}

function evaluateSimpleCommand(
  word: string,
  args: string[],
  ctx: CommandPolicyContext,
  depth: number,
): CommandPolicyResult {
  const cmd = stripWindowsExtension(word);
  const lowerArgs = args.map((a) => a.toLowerCase());

  if (FORBIDDEN_COMMANDS.has(cmd) || cmd.startsWith('mkfs.')) {
    return { risk: 'forbidden', allowed: false, ruleId: `cmd.${cmd}`, reason: `禁止执行危险命令: ${cmd}` };
  }

  if (cmd === 'dd') {
    if (lowerArgs.some((a) => a.startsWith('of=/dev/') || a.startsWith('of=\\\\.\\'))) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.dd.device', reason: '禁止直接写入磁盘设备' };
    }
    return { risk: 'high', allowed: true, ruleId: 'cmd.dd', reason: 'dd 可能写入磁盘，需谨慎确认' };
  }

  if (cmd === 'shred') {
    if (lowerArgs.some((a) => a.startsWith('/dev/'))) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.shred.device', reason: '禁止擦除磁盘设备' };
    }
    return { risk: 'high', allowed: true, ruleId: 'cmd.shred', reason: 'shred 会不可恢复地删除文件' };
  }

  if (cmd === 'rm') {
    const flags = lowerArgs.filter((a) => a.startsWith('-'));
    const targets = args.filter((a) => !a.startsWith('-'));
    const recursive = flags.some((f) => f.includes('r') || f === '--recursive');
    const force = flags.some((f) => f.includes('f') || f === '--force');
    if (targets.some((t) => isDangerousRmTarget(t, ctx))) {
      return {
        risk: 'forbidden',
        allowed: false,
        ruleId: 'cmd.rm.critical',
        reason: '禁止递归删除根目录/家目录/工作空间根',
      };
    }
    if (recursive && force) {
      return { risk: 'high', allowed: true, ruleId: 'cmd.rm.recursive', reason: '递归强制删除，需用户确认' };
    }
    if (recursive) {
      return { risk: 'high', allowed: true, ruleId: 'cmd.rm.recursive', reason: '递归删除，需用户确认' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.rm', reason: '删除文件' };
  }

  if (cmd === 'del' || cmd === 'erase') {
    if (hasAny(lowerArgs, ['/f', '/s', '/q'])) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.del.force', reason: '禁止强制/递归删除' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.del', reason: '删除文件' };
  }

  if (cmd === 'rmdir' || cmd === 'rd') {
    if (hasAny(lowerArgs, ['/s'])) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.rmdir.recursive', reason: '禁止递归删除目录' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.rmdir', reason: '删除目录' };
  }

  if (cmd === 'reg') {
    if (looksLikeSubcommand(args.slice(0, 1), ['add', 'delete', 'import', 'export'])) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.reg', reason: '禁止修改注册表' };
    }
    return { risk: 'high', allowed: true, ruleId: 'cmd.reg', reason: '注册表操作需确认' };
  }

  if (cmd === 'sc') {
    if (looksLikeSubcommand(args.slice(0, 1), ['stop', 'delete', 'config', 'create'])) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.sc', reason: '禁止修改系统服务' };
    }
    return { risk: 'high', allowed: true, ruleId: 'cmd.sc', reason: '服务操作需确认' };
  }

  if (cmd === 'net') {
    if (looksLikeSubcommand(args.slice(0, 1), ['user', 'localgroup', 'share', 'session'])) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.net', reason: '禁止修改系统账户/共享' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.net', reason: '网络/账户命令' };
  }

  if (cmd === 'schtasks') {
    if (looksLikeSubcommand(args, ['create', 'delete', 'change'])) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.schtasks', reason: '禁止修改计划任务' };
    }
    return { risk: 'high', allowed: true, ruleId: 'cmd.schtasks', reason: '计划任务操作需确认' };
  }

  if (cmd === 'chmod') {
    if (args.some((a) => /^0?777$/.test(a))) {
      return { risk: 'high', allowed: true, ruleId: 'cmd.chmod.777', reason: '设置 777 全权限，需确认' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.chmod', reason: '修改文件权限' };
  }

  if (cmd === 'chown' || cmd === 'chgrp') {
    return { risk: 'high', allowed: true, ruleId: 'cmd.chown', reason: '修改文件所有者，需确认' };
  }

  if (cmd === 'kill') {
    if (lowerArgs.includes('-9') || lowerArgs.includes('-kill')) {
      return { risk: 'high', allowed: true, ruleId: 'cmd.kill.9', reason: '强制终止进程，需确认' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.kill', reason: '终止进程' };
  }

  if (cmd === 'iptables' || cmd === 'nft' || cmd === 'netsh') {
    return { risk: 'high', allowed: true, ruleId: 'cmd.firewall', reason: '修改防火墙/网络配置，需确认' };
  }

  if (cmd === 'systemctl' || cmd === 'service') {
    if (looksLikeSubcommand(args.slice(0, 1), ['enable', 'disable', 'mask', 'unmask', 'stop', 'restart'])) {
      return { risk: 'high', allowed: true, ruleId: 'cmd.systemctl', reason: '修改系统服务，需确认' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.systemctl', reason: '系统服务操作' };
  }

  if (cmd === 'crontab') {
    if (hasAny(lowerArgs, ['-e', '-r'])) {
      return { risk: 'high', allowed: true, ruleId: 'cmd.crontab', reason: '修改/删除计划任务，需确认' };
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.crontab', reason: '计划任务操作' };
  }

  if (cmd === 'git') {
    if (
      args[0]?.toLowerCase() === 'push' &&
      lowerArgs.some((a) => a === '--force' || a === '-f' || a.startsWith('--force-with-lease'))
    ) {
      return { risk: 'high', allowed: true, ruleId: 'cmd.git.force-push', reason: '强制推送会覆盖远程历史，需确认' };
    }
    return { risk: 'none', allowed: true };
  }

  if (cmd === 'npm' || cmd === 'pnpm' || cmd === 'yarn' || cmd === 'bun') {
    if (args[0]?.toLowerCase() === 'publish') {
      return { risk: 'high', allowed: true, ruleId: 'cmd.publish', reason: '发布包到公共仓库，需确认' };
    }
    return { risk: 'none', allowed: true };
  }

  if (cmd === 'find') {
    const targets = args.filter((a) => !a.startsWith('-') && !a.startsWith('('));
    const rootTarget = targets[0] || '.';
    const dangerousRoot = /^(\/|~|\$HOME|\$\{HOME\})$/.test(rootTarget);
    const deletes = lowerArgs.includes('-delete');
    const execRm = lowerArgs.includes('-exec') && args.some((a) => a.toLowerCase() === 'rm');
    if (dangerousRoot && (deletes || execRm)) {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.find.delete-root', reason: '禁止从根目录批量删除' };
    }
    return { risk: 'none', allowed: true };
  }

  // 嵌套 shell：bash -c "...", cmd /c "...", powershell -Command "..."
  if (SHELL_COMMANDS.has(cmd)) {
    const nestedIndex = args.findIndex((a) =>
      ['-c', '/c', '/k', '-command', '-encodedcommand'].includes(a.toLowerCase()),
    );
    if (nestedIndex >= 0 && nestedIndex < args.length - 1) {
      const nested = args.slice(nestedIndex + 1).join(' ');
      if (depth >= 3) {
        return { risk: 'high', allowed: true, ruleId: 'cmd.nested.depth', reason: '嵌套命令层数过深' };
      }
      return evaluateCommandInternal(nested, ctx, depth + 1);
    }
    return { risk: 'medium', allowed: true, ruleId: 'cmd.shell', reason: '启动交互式 shell' };
  }

  if (cmd === 'xargs') {
    const nested = commandWord(args);
    if (nested.word) {
      if (depth >= 3) {
        return { risk: 'high', allowed: true, ruleId: 'cmd.xargs.depth', reason: '嵌套命令层数过深' };
      }
      return evaluateSimpleCommand(nested.word, nested.rest, ctx, depth + 1);
    }
  }

  if (cmd === 'exec') {
    return { risk: 'high', allowed: true, ruleId: 'cmd.exec', reason: 'exec 会替换当前进程，需确认' };
  }

  return { risk: 'none', allowed: true };
}

function evaluateCommandInternal(command: string, ctx: CommandPolicyContext, depth: number): CommandPolicyResult {
  if (!command.trim()) return { risk: 'none', allowed: true };

  const raw = command.toLowerCase();
  if (/:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:\s*&/.test(raw)) {
    return { risk: 'forbidden', allowed: false, ruleId: 'cmd.fork-bomb', reason: '检测到 fork 炸弹' };
  }
  if (raw.includes('/dev/tcp/') || raw.includes('/dev/udp/')) {
    return { risk: 'forbidden', allowed: false, ruleId: 'cmd.dev-tcp', reason: '检测到反弹 shell 设备' };
  }
  if (/(?:>|>>)\s*\/dev\/(?:sd|hd|vd|nvme|mmcblk)/.test(raw)) {
    return { risk: 'forbidden', allowed: false, ruleId: 'cmd.write-device', reason: '禁止直接写入磁盘设备' };
  }
  if (/bash\s+-i\s+>&|sh\s+-i\s+>&/.test(raw)) {
    return { risk: 'forbidden', allowed: false, ruleId: 'cmd.reverse-shell', reason: '检测到反弹 shell' };
  }

  const segments = splitCommandSegments(command);
  if (segments.length === 0) return { risk: 'none', allowed: true };

  let risk: CommandRisk = 'none';
  let reason: string | undefined;
  let ruleId: string | undefined;

  for (const segment of segments) {
    const tokenized = tokenize(segment.text);
    if (!tokenized.ok || tokenized.tokens.length === 0) {
      risk = maxRisk(risk, 'high');
      reason ||= '命令无法可靠解析，按高风险处理';
      ruleId ||= 'cmd.unparseable';
      continue;
    }

    const { word, rest } = commandWord(tokenized.tokens);
    if (!word) continue;

    const cmd = stripWindowsExtension(word);
    if (SHELL_COMMANDS.has(cmd) && segment.connector === '|') {
      return { risk: 'forbidden', allowed: false, ruleId: 'cmd.pipe-shell', reason: '禁止通过管道执行 shell' };
    }

    const result = evaluateSimpleCommand(word, rest, ctx, depth);
    if (RISK_ORDER[result.risk] > RISK_ORDER[risk]) {
      risk = result.risk;
      reason = result.reason;
      ruleId = result.ruleId;
    }
  }

  return { risk, allowed: risk !== 'forbidden', reason, ruleId };
}

/**
 * 评估命令风险。
 * `allowed` 只代表“是否属于硬禁止”；high 风险仍会被渲染进程要求用户确认。
 */
export function evaluateCommand(command: string, ctx: CommandPolicyContext = {}): CommandPolicyResult {
  return evaluateCommandInternal(command, ctx, 0);
}

/** 主进程最终校验：硬禁止命令直接拒绝；high 由上层确认流程处理。 */
export function checkCommandAllowed(command: string, ctx: CommandPolicyContext = {}): { ok: boolean; reason?: string } {
  const result = evaluateCommand(command, ctx);
  if (result.risk === 'forbidden') {
    return { ok: false, reason: result.reason };
  }
  return { ok: true };
}
