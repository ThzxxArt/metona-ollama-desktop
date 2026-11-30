import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';

const hoisted = vi.hoisted(() => ({ dir: '', failCopy: false, failUnlink: false }));

vi.mock('electron', () => ({
  app: { getPath: () => hoisted.dir },
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    copyFileSync: (...args: Parameters<typeof actual.copyFileSync>) => {
      if (hoisted.failCopy) throw new Error('copy failed');
      return actual.copyFileSync(...args);
    },
    unlinkSync: (...args: Parameters<typeof actual.unlinkSync>) => {
      if (hoisted.failUnlink) throw new Error('unlink failed');
      return actual.unlinkSync(...args);
    },
  };
});

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'metona-db-fs-err-'));
  hoisted.dir = tmpDir;
  hoisted.failCopy = false;
  hoisted.failUnlink = false;
  vi.resetModules();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('数据库文件操作失败路径', () => {
  it('损坏库备份失败时抛出明确错误且不删除原库', async () => {
    const dbPath = path.join(tmpDir, 'metona.db');
    fs.writeFileSync(dbPath, 'not a db');
    hoisted.failCopy = true;
    const mod = await import('../src/main/db/sqlite.js');
    await expect(mod.initDatabase()).rejects.toThrow('备份数据库失败');
    expect(fs.readFileSync(dbPath, 'utf-8')).toBe('not a db');
  });

  it('旧库删除失败（只读）时抛出明确错误并保留备份', async () => {
    const dbPath = path.join(tmpDir, 'metona.db');
    const old = new DatabaseSync(dbPath);
    old.exec('PRAGMA user_version = 0;');
    old.close();
    hoisted.failUnlink = true;
    const mod = await import('../src/main/db/sqlite.js');
    await expect(mod.initDatabase()).rejects.toThrow('无法替换旧数据库');
    expect(fs.existsSync(dbPath)).toBe(true);
    expect(fs.readdirSync(tmpDir).some((f) => f.startsWith('metona.db.legacy-0-'))).toBe(true);
  });
});
