import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const hoisted = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  ws: '',
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (c: string, f: (...a: unknown[]) => unknown) => hoisted.handlers.set(c, f) },
}));
vi.mock('../src/main/window-state.js', () => ({
  mainWindow: { webContents: { id: 1, send: vi.fn() }, isDestroyed: () => false },
}));
vi.mock('../src/main/workspace.js', () => ({ getWorkspaceDir: () => hoisted.ws }));

import { registerMemoryIPC } from '../src/main/ipc/memory.js';

const event = {
  sender: { id: 1, getURL: () => 'file:///index.html' },
  senderFrame: { url: 'file:///index.html' },
};

function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const fn = hoisted.handlers.get(channel);
  if (!fn) throw new Error(`missing ${channel}`);
  return Promise.resolve(fn(event, ...args));
}

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'metona-ipc-memory-'));
  hoisted.ws = tmpDir;
  hoisted.handlers.clear();
  registerMemoryIPC();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('IPC memory', () => {
  it('read 文件不存在返回空内容', async () => {
    await expect(invoke('memory:read')).resolves.toEqual({ success: true, content: '' });
  });

  it('write 空内容删除文件，非空写入', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    await expect(invoke('memory:write', '# METONA MEMORY\n', 'test')).resolves.toEqual({ success: true });
    expect(fs.readFileSync(p, 'utf-8')).toContain('METONA MEMORY');
    await expect(invoke('memory:read')).resolves.toMatchObject({
      success: true,
      content: expect.stringContaining('MEMORY'),
    });
    await expect(invoke('memory:write', '', 'clear')).resolves.toEqual({ success: true });
    expect(fs.existsSync(p)).toBe(false);
  });

  it('write 无 reason、清空空文件与自动创建工作空间', async () => {
    await expect(invoke('memory:write', '')).resolves.toEqual({ success: true });
    hoisted.ws = path.join(tmpDir, 'nested', 'ws');
    await expect(invoke('memory:write', '# METONA MEMORY\n')).resolves.toEqual({ success: true });
    expect(fs.existsSync(path.join(hoisted.ws, 'MEMORY.md'))).toBe(true);
  });

  it('write 内容校验失败', async () => {
    await expect(invoke('memory:write', 123)).rejects.toThrow('参数校验失败');
    await expect(invoke('memory:write', 'x'.repeat(6 * 1024 * 1024))).rejects.toThrow('参数校验失败');
    await expect(invoke('memory:write', '# METONA MEMORY\n', 123)).rejects.toThrow('参数校验失败');
  });

  it('init 创建模板文件', async () => {
    const result = (await invoke('memory:init')) as { success: boolean; action: string; existed: boolean };
    expect(result).toMatchObject({ success: true, action: 'created', existed: false });
    expect(fs.readFileSync(path.join(tmpDir, 'MEMORY.md'), 'utf-8')).toContain('# METONA MEMORY');
  });

  it('init 校验合法文件', async () => {
    fs.writeFileSync(
      path.join(tmpDir, 'MEMORY.md'),
      '# METONA MEMORY\n\n## fact | id: mem_20260101_001 | importance: 8 | tags: a,b\n内容\n',
    );
    const result = (await invoke('memory:init')) as { success: boolean; action: string; valid: boolean };
    expect(result).toMatchObject({ success: true, action: 'valid', valid: true });
  });

  it('init 非法文件备份并重建', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    fs.writeFileSync(p, 'broken content');
    const result = (await invoke('memory:init')) as { success: boolean; action: string; backedUp?: string };
    expect(result).toMatchObject({ success: true, action: 'recreated' });
    expect(result.backedUp && fs.existsSync(result.backedUp)).toBe(true);
    expect(fs.readFileSync(p, 'utf-8')).toContain('# METONA MEMORY');
  });

  it('init 空文件与非法 importance 均重建', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    fs.writeFileSync(p, '');
    await expect(invoke('memory:init')).resolves.toMatchObject({ success: true, action: 'recreated' });
    fs.writeFileSync(p, '# METONA MEMORY\n\n## fact | id: mem_20260101_001 | importance: 99 | tags: a\n内容\n');
    await expect(invoke('memory:init')).resolves.toMatchObject({ success: true, action: 'recreated' });
  });

  it('backup 复制现有 MEMORY.md 为 .bak-<ts>，原文件保持不变', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    const content = '# METONA MEMORY\n\n## fact | id: mem_20260101_001 | importance: 5 | tags: a\n内容\n';
    fs.writeFileSync(p, content);
    const result = (await invoke('memory:backup')) as { success: boolean; existed: boolean; path: string };
    expect(result.success).toBe(true);
    expect(result.existed).toBe(true);
    expect(result.path).toMatch(/MEMORY\.md\.bak-\d+$/);
    expect(fs.readFileSync(result.path, 'utf-8')).toBe(content);
    expect(fs.readFileSync(p, 'utf-8')).toBe(content);
  });

  it('backup 文件不存在时不创建副本', async () => {
    await expect(invoke('memory:backup')).resolves.toEqual({ success: true, existed: false });
  });

  it('init 工作空间目录不存在时自动创建', async () => {
    hoisted.ws = path.join(tmpDir, 'nested', 'ws');
    const result = (await invoke('memory:init')) as { success: boolean; action: string };
    expect(result).toMatchObject({ success: true, action: 'created' });
  });

  it('write 拒绝非法格式与重复 ID，并接受 v2 元数据', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    const valid =
      '# METONA MEMORY\n\n## fact | id: mem_20260101_001 | importance: 8 | tags: a | created: 1700000000000 | updated: 1700000001000 | pinned: true\n内容\n';
    await expect(invoke('memory:write', valid, 'v2')).resolves.toEqual({ success: true });
    expect(fs.readFileSync(p, 'utf-8')).toContain('pinned: true');

    const invalid = '# METONA MEMORY\n\n## fact | id: mem_20260101_001 | importance: 99 | tags: a\n内容\n';
    const bad = (await invoke('memory:write', invalid, 'bad')) as { success: boolean; error?: string };
    expect(bad.success).toBe(false);
    expect(bad.error).toContain('格式校验失败');
    expect(fs.readFileSync(p, 'utf-8')).toBe(valid);

    const duplicate =
      '# METONA MEMORY\n\n## fact | id: mem_20260101_001 | importance: 5 | tags: a\n甲\n## fact | id: mem_20260101_001 | importance: 5 | tags: b\n乙\n';
    await expect(invoke('memory:write', duplicate)).resolves.toMatchObject({ success: false });
  });

  it('init 校验 v2 元数据并通过', async () => {
    fs.writeFileSync(
      path.join(tmpDir, 'MEMORY.md'),
      '# METONA MEMORY\n\n## rule | id: mem_20260101_001 | importance: 9 | tags: r | pinned: true | decay: 2\n规则\n',
    );
    await expect(invoke('memory:init')).resolves.toMatchObject({ success: true, action: 'valid', valid: true });
  });

  it('同毫秒连续备份生成不同路径且不覆盖旧备份', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    fs.writeFileSync(p, 'first copy');
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    try {
      const first = (await invoke('memory:backup')) as { success: boolean; path: string };
      fs.writeFileSync(p, 'second copy');
      const second = (await invoke('memory:backup')) as { success: boolean; path: string };
      expect(first.success).toBe(true);
      expect(second.success).toBe(true);
      expect(first.path).not.toBe(second.path);
      expect(first.path).toMatch(/MEMORY\.md\.bak-1700000000000$/);
      expect(second.path).toMatch(/MEMORY\.md\.bak-1700000000000-1$/);
      expect(fs.readFileSync(first.path, 'utf-8')).toBe('first copy');
      expect(fs.readFileSync(second.path, 'utf-8')).toBe('second copy');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('BOM/CRLF 文件写入与 init 校验通过，且原子写入不残留临时文件', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    const crlf =
      '\uFEFF# METONA MEMORY\r\n\r\n## fact | id: mem_20260101_001 | importance: 8 | tags: a, b\r\n第一行\r\n第二行\r\n';
    await expect(invoke('memory:write', crlf, 'crlf')).resolves.toEqual({ success: true });
    expect(fs.readdirSync(tmpDir).some((name) => name.includes('.tmp-'))).toBe(false);
    await expect(invoke('memory:init')).resolves.toMatchObject({ success: true, action: 'valid', valid: true });
    expect(fs.readFileSync(p, 'utf-8')).toBe(crlf);
  });

  it('write 拒绝条目外杂散内容且不覆盖原文件', async () => {
    const p = path.join(tmpDir, 'MEMORY.md');
    const valid = '# METONA MEMORY\n\n## fact | id: mem_20260101_001 | importance: 5 | tags: a\n内容\n';
    await expect(invoke('memory:write', valid)).resolves.toEqual({ success: true });
    const invalid = '# METONA MEMORY\n\ngarbage outside entry\n';
    const result = (await invoke('memory:write', invalid)) as { success: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(result.error).toContain('格式校验失败');
    expect(fs.readFileSync(p, 'utf-8')).toBe(valid);
  });
});
