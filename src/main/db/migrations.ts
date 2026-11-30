/**
 * Metona Ollama Desktop - SQLite schema 版本兼容与备份（0.18.5）
 *
 * 0.18.5 不修改 schema，`user_version` 继续保持 180。本模块只负责在打开数据库前
 * 判断版本并做可回滚处理：
 * - 无库：创建空库，由调用方建表
 * - 180：保留
 * - <180 或 0：备份为 metona.db.legacy-<version>-<ts>，再创建新库
 * - >180：备份为 metona.db.newer-<version>-<ts>，再创建新库，绝不删除备份
 * - 无法读取：备份为 metona.db.corrupt-<ts>，再创建新库
 *
 * 备份同时复制 -wal / -shm，避免 WAL 中尚未 checkpoint 的数据丢失。
 */

import { DatabaseSync } from 'node:sqlite';
import * as fs from 'fs';
import * as path from 'path';

export const CURRENT_SCHEMA_VERSION = 180;

/** 备份原因：legacy-<version> / newer-<version> / corrupt */
export type BackupReason = string;

export interface MigrationFileOps {
  /** 覆盖复制实现（测试注入） */
  copyFile?: (src: string, dest: string) => void;
  /** 覆盖删除实现（测试注入；只读文件系统会抛错） */
  removeFile?: (file: string) => void;
}

export interface MigrationOptions extends MigrationFileOps {
  /** 覆盖备份时间戳（测试注入） */
  now?: number;
}

export type SchemaStatus = 'created' | 'current' | 'legacy' | 'newer' | 'corrupt';

export interface SchemaCompatibilityResult {
  status: SchemaStatus;
  /** 迁移前读取到的版本；无库时为 null */
  version: number | null;
  /** 备份文件主路径（不含 -wal/-shm） */
  backupPath?: string;
  /** 面向日志/提示的说明 */
  warning?: string;
}

function copyFileDefault(src: string, dest: string): void {
  fs.copyFileSync(src, dest);
}

function removeFileDefault(file: string): void {
  fs.unlinkSync(file);
}

/** 读取 user_version；文件不存在或无法解析（损坏/非 SQLite）返回 null */
export function readSchemaVersion(dbPath: string): number | null {
  if (!fs.existsSync(dbPath)) return null;
  let probe: DatabaseSync | null = null;
  try {
    probe = new DatabaseSync(dbPath, { readOnly: true });
    const row = probe.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    const version = Number(row?.user_version ?? 0);
    return Number.isFinite(version) ? version : null;
  } catch {
    return null;
  } finally {
    try {
      probe?.close();
    } catch {
      /* 探测连接关闭失败不影响结果 */
    }
  }
}

/**
 * 复制数据库及其 wal/shm 到 `<dbPath>.<reason>-<ts>`。
 * 任一副本失败时清理已创建的部分副本并抛错，原始数据库保持不动。
 */
export function backupDatabase(dbPath: string, reason: BackupReason, options: MigrationOptions = {}): string {
  const ts = options.now ?? Date.now();
  const backupPath = `${dbPath}.${reason}-${ts}`;
  const copyFile = options.copyFile ?? copyFileDefault;
  const removeFile = options.removeFile ?? removeFileDefault;
  const copied: string[] = [];

  try {
    copyFile(dbPath, backupPath);
    copied.push(backupPath);
    for (const suffix of ['-wal', '-shm']) {
      const source = `${dbPath}${suffix}`;
      if (!fs.existsSync(source)) continue;
      const dest = `${backupPath}${suffix}`;
      copyFile(source, dest);
      copied.push(dest);
    }
    return backupPath;
  } catch (err) {
    for (const file of copied) {
      try {
        removeFile(file);
      } catch {
        /* 清理失败时保留部分副本，原始数据库仍未删除 */
      }
    }
    throw new Error(`备份数据库失败 ${dbPath}: ${(err as Error).message}`);
  }
}

function writeMarker(markerPath: string, content: string): void {
  try {
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(markerPath, content);
  } catch {
    /* marker 只是辅助信息，写失败不影响版本判断 */
  }
}

function createEmptyDatabase(dbPath: string): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const created = new DatabaseSync(dbPath);
  created.close();
}

/**
 * 在打开数据库前执行版本兼容检查。
 *
 * 返回 status 供调用方记录日志；本函数不创建业务表、不修改 user_version。
 * 需要替换旧库时，先完成完整备份，再删除原 db/wal/shm；删除失败（只读文件系统）
 * 会抛错并保留备份，绝不静默继续。
 */
export function ensureSchemaCompatible(
  dbPath: string,
  markerPath: string,
  options: MigrationOptions = {},
): SchemaCompatibilityResult {
  if (!fs.existsSync(dbPath)) {
    createEmptyDatabase(dbPath);
    const result: SchemaCompatibilityResult = { status: 'created', version: null };
    writeMarker(markerPath, `schema=${CURRENT_SCHEMA_VERSION}\ncreated=${new Date().toISOString()}\n`);
    return result;
  }

  const version = readSchemaVersion(dbPath);

  if (version === CURRENT_SCHEMA_VERSION) {
    writeMarker(markerPath, `schema=${CURRENT_SCHEMA_VERSION}\nrecovered=${new Date().toISOString()}\n`);
    return { status: 'current', version };
  }

  const removeFile = options.removeFile ?? removeFileDefault;
  const status: SchemaStatus = version === null ? 'corrupt' : version > CURRENT_SCHEMA_VERSION ? 'newer' : 'legacy';
  const reason = status === 'corrupt' ? 'corrupt' : `${status}-${version}`;
  const backupPath = backupDatabase(dbPath, reason, options);

  if (status === 'newer') {
    // 未来版本（例如 0.19 降级回 0.18.5）：只备份，不删除备份。
    console.warn(
      `[db] 数据库版本 ${version} 高于当前支持的 ${CURRENT_SCHEMA_VERSION}，已完整备份到 ${backupPath}，将创建全新数据库（备份不会被删除）`,
    );
  } else if (status === 'legacy') {
    console.warn(`[db] 数据库版本 ${version} 低于 ${CURRENT_SCHEMA_VERSION}，已备份到 ${backupPath}，将创建全新数据库`);
  } else {
    console.warn(`[db] 无法识别现有数据库，已备份到 ${backupPath}，将创建全新数据库`);
  }

  try {
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      if (fs.existsSync(file)) removeFile(file);
    }
  } catch (err) {
    throw new Error(`无法替换旧数据库 ${dbPath}（可能为只读）：${(err as Error).message}；原库已备份到 ${backupPath}`);
  }

  createEmptyDatabase(dbPath);
  const warning =
    status === 'newer'
      ? `数据库版本 ${version} 高于当前支持版本 ${CURRENT_SCHEMA_VERSION}，原库已备份到 ${backupPath}`
      : `数据库版本 ${version ?? 'unknown'} 已备份到 ${backupPath}`;
  return { status, version, backupPath, warning };
}
