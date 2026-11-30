import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import {
  CURRENT_SCHEMA_VERSION,
  backupDatabase,
  ensureSchemaCompatible,
  readSchemaVersion,
} from '../src/main/db/migrations.js';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metona-migrations-'));
  tempDirs.push(dir);
  return dir;
}

function makeDatabase(dir: string, version: number, table = 'legacy_data'): string {
  const dbPath = path.join(dir, 'metona.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE ${table}(id INTEGER PRIMARY KEY, value TEXT);`);
  db.prepare(`INSERT INTO ${table}(value) VALUES (?)`).run('keep-me');
  db.exec(`PRAGMA user_version = ${version}`);
  db.close();
  return dbPath;
}

function tableExists(dbPath: string, table: string): boolean {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT name FROM sqlite_master WHERE name = ?').all(table).length > 0;
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('DB migration 版本判断', () => {
  it('当前版本常量为 180', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(180);
  });

  it('无库时创建空库与 marker', () => {
    const dir = tempDir();
    const dbPath = path.join(dir, 'metona.db');
    const markerPath = path.join(dir, 'metona-0.18.schema');
    const result = ensureSchemaCompatible(dbPath, markerPath);
    expect(result).toMatchObject({ status: 'created', version: null });
    expect(fs.existsSync(dbPath)).toBe(true);
    expect(readSchemaVersion(dbPath)).toBe(0);
    expect(fs.readFileSync(markerPath, 'utf-8')).toContain('schema=180');
  });

  it('180 保留数据并补 marker', () => {
    const dir = tempDir();
    const dbPath = makeDatabase(dir, 180, 'sessions');
    const markerPath = path.join(dir, 'metona-0.18.schema');
    const result = ensureSchemaCompatible(dbPath, markerPath);
    expect(result).toMatchObject({ status: 'current', version: 180 });
    expect(readSchemaVersion(dbPath)).toBe(180);
    expect(tableExists(dbPath, 'sessions')).toBe(true);
    expect(fs.existsSync(markerPath)).toBe(true);
    expect(fs.readdirSync(dir).some((name) => name.includes('.legacy-'))).toBe(false);
  });

  it('0 与 <180 备份为 legacy-<version>-<ts> 后新建', () => {
    for (const version of [0, 179]) {
      const dir = tempDir();
      const dbPath = makeDatabase(dir, version);
      const result = ensureSchemaCompatible(dbPath, path.join(dir, 'marker'));
      expect(result.status).toBe('legacy');
      expect(result.version).toBe(version);
      expect(result.backupPath).toMatch(new RegExp(`metona\\.db\\.legacy-${version}-\\d+$`));
      const backupPath = result.backupPath!;
      expect(fs.existsSync(backupPath)).toBe(true);
      expect(tableExists(backupPath, 'legacy_data')).toBe(true);
      expect(tableExists(dbPath, 'legacy_data')).toBe(false);
      expect(readSchemaVersion(dbPath)).toBe(0);
    }
  });

  it('>180 备份为 newer-<version>-<ts>，记录警告且绝不删除备份', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = tempDir();
    const dbPath = makeDatabase(dir, 181, 'future_data');
    const result = ensureSchemaCompatible(dbPath, path.join(dir, 'marker'));
    expect(result.status).toBe('newer');
    expect(result.version).toBe(181);
    expect(result.warning).toContain('高于当前支持版本');
    expect(result.backupPath).toMatch(/metona\.db\.newer-181-\d+$/);
    expect(fs.existsSync(result.backupPath!)).toBe(true);
    expect(tableExists(result.backupPath!, 'future_data')).toBe(true);
    expect(tableExists(dbPath, 'future_data')).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('备份不会被删除'));
  });

  it('损坏库备份为 corrupt-<ts> 后新建，且保留原始字节', () => {
    const dir = tempDir();
    const dbPath = path.join(dir, 'metona.db');
    fs.writeFileSync(dbPath, 'not a sqlite database');
    const result = ensureSchemaCompatible(dbPath, path.join(dir, 'marker'));
    expect(result.status).toBe('corrupt');
    expect(result.version).toBeNull();
    expect(result.backupPath).toMatch(/metona\.db\.corrupt-\d+$/);
    expect(fs.readFileSync(result.backupPath!, 'utf-8')).toBe('not a sqlite database');
    expect(readSchemaVersion(dbPath)).toBe(0);
  });

  it('只读文件系统无法替换时抛错并保留原库与备份', () => {
    const dir = tempDir();
    const dbPath = makeDatabase(dir, 179, 'readonly_data');
    expect(() =>
      ensureSchemaCompatible(dbPath, path.join(dir, 'marker'), {
        removeFile: () => {
          throw new Error('EACCES: read-only file system');
        },
      }),
    ).toThrow(/只读/);
    expect(tableExists(dbPath, 'readonly_data')).toBe(true);
    const backups = fs.readdirSync(dir).filter((name) => name.startsWith('metona.db.legacy-179-'));
    expect(backups).toHaveLength(1);
    expect(tableExists(path.join(dir, backups[0]), 'readonly_data')).toBe(true);
  });

  it('备份失败时不删除原库，并清理部分副本', () => {
    const dir = tempDir();
    const dbPath = makeDatabase(dir, 179);
    const ts = 123456;
    const blocked = `${dbPath}.legacy-179-${ts}`;
    fs.mkdirSync(blocked);
    fs.writeFileSync(path.join(blocked, 'occupied'), 'x');
    expect(() => ensureSchemaCompatible(dbPath, path.join(dir, 'marker'), { now: ts })).toThrow(/备份数据库失败/);
    expect(tableExists(dbPath, 'legacy_data')).toBe(true);
    expect(fs.existsSync(path.join(blocked, 'occupied'))).toBe(true);
  });

  it('backupDatabase 同时复制 db/wal/shm，复制失败时清理', () => {
    const dir = tempDir();
    const dbPath = makeDatabase(dir, 180);
    fs.writeFileSync(`${dbPath}-wal`, 'wal-bytes');
    fs.writeFileSync(`${dbPath}-shm`, 'shm-bytes');
    const backupPath = backupDatabase(dbPath, 'manual', { now: 42 });
    expect(fs.readFileSync(`${backupPath}-wal`, 'utf-8')).toBe('wal-bytes');
    expect(fs.readFileSync(`${backupPath}-shm`, 'utf-8')).toBe('shm-bytes');
    expect(fs.readFileSync(backupPath)).toEqual(fs.readFileSync(dbPath));

    const secondDir = tempDir();
    const secondDb = makeDatabase(secondDir, 180);
    const failureTs = 7;
    fs.mkdirSync(`${secondDb}.manual-${failureTs}`);
    expect(() => backupDatabase(secondDb, 'manual', { now: failureTs })).toThrow(/备份数据库失败/);
    expect(tableExists(secondDb, 'legacy_data')).toBe(true);

    // 主库复制成功后 wal 复制失败：清理已创建的主库副本，原库保持不动
    const thirdDir = tempDir();
    const thirdDb = makeDatabase(thirdDir, 180);
    fs.writeFileSync(`${thirdDb}-wal`, 'wal');
    let copyCalls = 0;
    expect(() =>
      backupDatabase(thirdDb, 'manual', {
        now: 9,
        copyFile: (src, dest) => {
          copyCalls++;
          if (copyCalls === 2) throw new Error('wal copy failed');
          fs.copyFileSync(src, dest);
        },
      }),
    ).toThrow(/备份数据库失败/);
    expect(fs.existsSync(`${thirdDb}.manual-9`)).toBe(false);
    expect(tableExists(thirdDb, 'legacy_data')).toBe(true);
  });

  it('readSchemaVersion 对不存在/损坏文件返回 null', () => {
    const dir = tempDir();
    expect(readSchemaVersion(path.join(dir, 'missing.db'))).toBeNull();
    fs.writeFileSync(path.join(dir, 'bad.db'), 'garbage');
    expect(readSchemaVersion(path.join(dir, 'bad.db'))).toBeNull();
  });
});
