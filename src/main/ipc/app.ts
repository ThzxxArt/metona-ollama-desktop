/**
 * 应用 / 文件对话框 / 系统信息 / 更新检查 IPC。
 * 所有通道均经过发送方校验与入参校验。
 */

import { dialog, shell, app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { z } from 'zod';
import { mainWindow } from '../window-state.js';
import { showNotification } from '../utils.js';
import { checkPathAllowed } from '../tool-security.js';
import { handleTrusted, onTrusted, parseArgs } from './register.js';

const filePathSchema = z.string().min(1).max(4096);
const openExternalSchema = z
  .string()
  .max(4096)
  .refine((url) => /^(https?:\/\/|mailto:)/i.test(url), '仅允许 http/https/mailto 链接');

const dialogFiltersSchema = z
  .array(
    z.object({
      name: z.string().min(1).max(128),
      extensions: z.array(z.string().min(1).max(32)).min(1).max(128),
    }),
  )
  .max(32);

const openFileOptionsSchema = z
  .object({
    filters: dialogFiltersSchema.optional(),
    properties: z.array(z.string().max(64)).max(16).optional(),
    multiple: z.boolean().optional(),
  })
  .strict();

const saveFileOptionsSchema = z
  .object({
    defaultPath: z.string().max(4096).optional(),
    filters: dialogFiltersSchema.optional(),
  })
  .strict();

const DIALOG_PROPERTIES = new Set([
  'openFile',
  'openDirectory',
  'multiSelections',
  'showHiddenFiles',
  'createDirectory',
  'promptToCreate',
  'noResolveAliases',
  'treatPackageAsDirectory',
  'dontAddToRecent',
]);

/** 用户在保存对话框中明确选择的路径，5 分钟内允许一次性写入。 */
const approvedWritePaths = new Map<string, number>();
const WRITE_APPROVAL_TTL_MS = 5 * 60_000;

export function approveWritePath(filePath: string): void {
  approvedWritePaths.set(path.resolve(filePath), Date.now() + WRITE_APPROVAL_TTL_MS);
}

export function isWriteApproved(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  const expiry = approvedWritePaths.get(resolved);
  if (!expiry) return false;
  if (Date.now() > expiry) {
    approvedWritePaths.delete(resolved);
    return false;
  }
  return true;
}

export function consumeWriteApproval(filePath: string): void {
  approvedWritePaths.delete(path.resolve(filePath));
}

export function resetWriteApprovals(): void {
  approvedWritePaths.clear();
}

function sysInfo() {
  return {
    homeDir: os.homedir(),
    tmpDir: os.tmpdir(),
    shell: process.env.SHELL || process.env.ComSpec || (process.platform === 'win32' ? 'cmd.exe' : 'bash'),
    arch: os.arch(),
    platform: os.platform(),
    hostname: os.hostname(),
    username: os.userInfo().username,
  };
}

function requireMainWindow(): NonNullable<typeof mainWindow> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('主窗口不可用');
  }
  return mainWindow;
}

/** 严格 semver 比较：正式版 > 预发布版，数字标识按数值比较。 */
function compareVersions(a: string, b: string): number {
  const parse = (v: string): { core: number[]; pre: string[] } => {
    const cleaned = v.replace(/^v/, '').split('+')[0];
    const [corePart, prePart] = cleaned.split('-', 2);
    const core = corePart.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return { core, pre: prePart ? prePart.split('.') : [] };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.core.length, pb.core.length); i++) {
    const diff = (pa.core[i] || 0) - (pb.core[i] || 0);
    if (diff !== 0) return diff;
  }
  if (pa.pre.length === 0 && pb.pre.length > 0) return 1;
  if (pb.pre.length === 0 && pa.pre.length > 0) return -1;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    if (pa.pre[i] === undefined) return -1;
    if (pb.pre[i] === undefined) return 1;
    const na = /^\d+$/.test(pa.pre[i]) ? Number(pa.pre[i]) : null;
    const nb = /^\d+$/.test(pb.pre[i]) ? Number(pb.pre[i]) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na - nb;
    } else if (na !== null) {
      return -1;
    } else if (nb !== null) {
      return 1;
    } else if (pa.pre[i] !== pb.pre[i]) {
      return pa.pre[i] < pb.pre[i] ? -1 : 1;
    }
  }
  return 0;
}

export function registerAppIPC(): void {
  handleTrusted('dialog:openFile', async (_, rawOptions?: unknown) => {
    const options = rawOptions === undefined ? undefined : parseArgs(openFileOptionsSchema, rawOptions);
    let dialogProperties: string[];
    if (options?.properties?.length) {
      dialogProperties = options.properties.filter((p) => DIALOG_PROPERTIES.has(p));
      if (dialogProperties.length === 0) dialogProperties = ['openFile'];
    } else {
      dialogProperties = ['openFile'];
      if (options?.multiple !== false) dialogProperties.push('multiSelections');
    }
    if (options?.multiple === false) {
      dialogProperties = dialogProperties.filter((p) => p !== 'multiSelections');
    }
    const result = await dialog.showOpenDialog(requireMainWindow(), {
      properties: dialogProperties as Array<
        'openFile' | 'openDirectory' | 'multiSelections' | 'showHiddenFiles' | 'createDirectory' | 'promptToCreate'
      >,
      filters: options?.filters || [{ name: '所有文件', extensions: ['*'] }],
    });
    if (result.canceled) return null;
    return result.filePaths;
  });

  handleTrusted('dialog:saveFile', async (_, rawOptions?: unknown) => {
    const options = rawOptions === undefined ? undefined : parseArgs(saveFileOptionsSchema, rawOptions);
    const result = await dialog.showSaveDialog(requireMainWindow(), {
      defaultPath: options?.defaultPath || 'export',
      filters: options?.filters || [{ name: '所有文件', extensions: ['*'] }],
    });
    if (result.canceled || !result.filePath) return null;
    // 用户明确选择了导出路径：登记一次性写授权，绕开默认写白名单。
    approveWritePath(result.filePath);
    return result.filePath;
  });

  handleTrusted('dialog:openDirectory', async () => {
    const result = await dialog.showOpenDialog(requireMainWindow(), { properties: ['openDirectory'] });
    if (result.canceled) return null;
    return result.filePaths;
  });

  handleTrusted('fs:readFile', async (_, rawPath: unknown) => {
    const filePath = parseArgs(filePathSchema, rawPath);
    try {
      const check = checkPathAllowed(path.resolve(filePath), 'read');
      if (!check.ok) return { success: false, error: check.reason };
      const stat = await fs.promises.stat(filePath);
      if (stat.size > 50 * 1024 * 1024) {
        return { success: false, error: `文件超过 50MB 读取限制: ${stat.size} bytes` };
      }
      const content = await fs.promises.readFile(filePath, 'utf-8');
      return { success: true, content, name: path.basename(filePath) };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  handleTrusted('fs:readFileBase64', async (_, rawPath: unknown) => {
    const filePath = parseArgs(filePathSchema, rawPath);
    try {
      const check = checkPathAllowed(path.resolve(filePath), 'read');
      if (!check.ok) return { success: false, error: check.reason };
      const stat = await fs.promises.stat(filePath);
      if (stat.size > 50 * 1024 * 1024) {
        return { success: false, error: `文件超过 50MB 读取限制: ${stat.size} bytes` };
      }
      const buf = await fs.promises.readFile(filePath);
      return { success: true, content: buf.toString('base64'), size: buf.length, name: path.basename(filePath) };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  handleTrusted('fs:writeFile', async (_, rawPath: unknown, rawContent: unknown, encoding?: unknown) => {
    const filePath = parseArgs(filePathSchema, rawPath);
    const content = parseArgs(z.string().max(128 * 1024 * 1024), rawContent);
    const enc = encoding === undefined ? 'utf-8' : parseArgs(z.enum(['utf-8', 'latin1', 'base64']), encoding);
    try {
      // 保存对话框授权优先；命中后写成功才消费，失败可重试。
      const approved = isWriteApproved(filePath);
      if (!approved) {
        const check = checkPathAllowed(path.resolve(filePath), 'write');
        if (!check.ok) return { success: false, error: check.reason };
      }
      await fs.promises.writeFile(filePath, content, enc);
      if (approved) consumeWriteApproval(filePath);
      return { success: true };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  handleTrusted('notify', (_, title: unknown, body: unknown) => {
    showNotification(parseArgs(z.string().max(200), title), parseArgs(z.string().max(2000), body));
  });

  handleTrusted('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    userDataPath: app.getPath('userData'),
  }));

  onTrusted('app:sys:sync', (event) => {
    event.returnValue = sysInfo();
  });

  handleTrusted('app:checkUpdate', async () => {
    try {
      const current = String(app.getVersion());
      const response = await fetch('https://api.github.com/repos/ThzxxArt/metona-ollama-desktop/releases/latest', {
        headers: { 'User-Agent': `Metona-Ollama/${current}`, Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return { hasUpdate: false, current };
      const release = (await response.json()) as { tag_name?: string; html_url?: string };
      const latest = String(release.tag_name || '').replace(/^v/, '');
      if (!latest) return { hasUpdate: false, current };
      const cmp = (a: string, b: string): number => compareVersions(a, b);
      return {
        hasUpdate: cmp(latest, current) > 0,
        current,
        latest,
        url: release.html_url || 'https://github.com/ThzxxArt/metona-ollama-desktop/releases/latest',
      };
    } catch (err) {
      return { hasUpdate: false, error: (err as Error).message };
    }
  });

  handleTrusted('app:readResource', (_, rawName: unknown) => {
    const name = parseArgs(z.string().min(1).max(256), rawName);
    const safe = path.basename(name);
    if (!safe || safe.startsWith('.')) {
      return { success: false, error: `非法资源名: ${name}` };
    }
    const base = app.isPackaged
      ? path.join(app.getAppPath(), 'dist', 'renderer')
      : path.join(app.getAppPath(), 'src', 'renderer', 'public');
    const filePath = path.join(base, safe);
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      return { success: true, content };
    } catch {
      return { success: false, error: `资源不存在: ${safe}` };
    }
  });

  handleTrusted('window:minimize', () => mainWindow?.minimize());
  handleTrusted('window:maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  handleTrusted('window:close', () => mainWindow?.close());

  handleTrusted('shell:openExternal', (_, rawUrl: unknown) => {
    const url = parseArgs(openExternalSchema, rawUrl);
    void shell.openExternal(url);
  });
}
