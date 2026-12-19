/**
 * MEMORY.md 专用 IPC（绕过路径白名单，仅限工作空间 MEMORY.md）。
 * 所有通道均经过发送方校验与入参校验；写入前使用共享格式校验并原子替换。
 */

import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod';
import { sendLog } from './shared.js';
import { handleTrusted, parseArgs } from './register.js';
import { getWorkspaceDir } from '../workspace.js';
import { MEMORY_FILE_HEADER, MEMORY_FILE_NAME, validateMemoryMd } from '../../shared/memory-format.js';

const memoryContentSchema = z.string().max(5 * 1024 * 1024);
const reasonSchema = z.string().max(200).optional();

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fs.promises.writeFile(tmpPath, content, 'utf-8');
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      /* 清理临时文件失败不覆盖原始错误 */
    }
    throw err;
  }
}

/** 生成唯一的 MEMORY.md 备份路径（同毫秒多次备份时追加序号，避免覆盖旧备份）。 */
function getUniqueBackupPath(memoryPath: string): string {
  const base = `${memoryPath}.bak-${Date.now()}`;
  let candidate = base;
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = `${base}-${suffix++}`;
  }
  return candidate;
}

export function registerMemoryIPC(): void {
  handleTrusted('memory:read', async () => {
    const memoryPath = path.join(getWorkspaceDir(), MEMORY_FILE_NAME);
    try {
      if (!fs.existsSync(memoryPath)) return { success: true, content: '' };
      const content = await fs.promises.readFile(memoryPath, 'utf-8');
      return { success: true, content };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  });

  handleTrusted('memory:write', async (_, rawContent: unknown, rawReason?: unknown) => {
    const content = parseArgs(memoryContentSchema, rawContent);
    const reason = rawReason === undefined ? undefined : parseArgs(reasonSchema, rawReason);
    const wsDir = getWorkspaceDir();
    const memoryPath = path.join(wsDir, MEMORY_FILE_NAME);
    const reasonTag = reason ? `（${reason}）` : '';
    try {
      if (!fs.existsSync(wsDir)) await fs.promises.mkdir(wsDir, { recursive: true });
      if (content === '' || content.trim() === '') {
        if (fs.existsSync(memoryPath)) await fs.promises.unlink(memoryPath);
        sendLog('info', '🧠 memory:write', `MEMORY.md 已清空${reasonTag}`);
        return { success: true };
      }
      const validation = validateMemoryMd(content);
      if (!validation.valid) {
        sendLog('warn', '🧠 memory:write 被拒绝', `格式校验失败: ${validation.error || '未知错误'}${reasonTag}`);
        return { success: false, error: `MEMORY.md 格式校验失败: ${validation.error || '未知错误'}` };
      }
      await atomicWriteFile(memoryPath, content);
      sendLog('success', '🧠 memory:write', `MEMORY.md 已写入 (${content.length} 字符)${reasonTag}`);
      return { success: true };
    } catch (err) {
      sendLog('error', '🧠 memory:write 失败', (err as Error).message);
      return { success: false, error: (err as Error).message };
    }
  });

  // 备份恢复专用：把现有 MEMORY.md 复制为 MEMORY.md.bak-<ts>，不修改原文件
  handleTrusted('memory:backup', async () => {
    const wsDir = getWorkspaceDir();
    const memoryPath = path.join(wsDir, MEMORY_FILE_NAME);
    try {
      if (!fs.existsSync(memoryPath)) return { success: true, existed: false };
      const bakPath = getUniqueBackupPath(memoryPath);
      await fs.promises.copyFile(memoryPath, bakPath);
      sendLog('info', '🧠 MEMORY.md 已备份', `路径: ${bakPath}`);
      return { success: true, existed: true, path: bakPath };
    } catch (err) {
      sendLog('error', '🧠 MEMORY.md 备份失败', (err as Error).message);
      return { success: false, existed: false, error: (err as Error).message };
    }
  });

  handleTrusted('memory:init', async () => {
    const wsDir = getWorkspaceDir();
    const memoryPath = path.join(wsDir, MEMORY_FILE_NAME);
    const result: { action: string; existed: boolean; valid: boolean; backedUp?: string } = {
      action: '',
      existed: false,
      valid: false,
    };

    try {
      if (!fs.existsSync(wsDir)) {
        await fs.promises.mkdir(wsDir, { recursive: true });
        sendLog('info', '🧠 memory:init', `工作空间目录已创建: ${wsDir}`);
      }

      const exists = fs.existsSync(memoryPath);
      result.existed = exists;

      if (!exists) {
        await atomicWriteFile(memoryPath, MEMORY_FILE_HEADER);
        result.action = 'created';
        sendLog('success', '🧠 MEMORY.md 已创建', `路径: ${memoryPath}`);
      } else {
        const content = await fs.promises.readFile(memoryPath, 'utf-8');
        const validation = validateMemoryMd(content);
        result.valid = validation.valid;
        if (!result.valid) {
          const bakPath = getUniqueBackupPath(memoryPath);
          await fs.promises.copyFile(memoryPath, bakPath);
          result.backedUp = bakPath;
          await atomicWriteFile(memoryPath, MEMORY_FILE_HEADER);
          result.action = 'recreated';
          sendLog(
            'warn',
            '🧠 MEMORY.md 格式不符合规范，已备份并重建',
            `原因: ${validation.error || '未知'} | 原文件 → ${bakPath} | 新文件已创建: ${memoryPath}`,
          );
        } else {
          result.action = 'valid';
          sendLog(
            'info',
            '🧠 MEMORY.md 格式校验通过',
            `路径: ${memoryPath} | ${content.split('\n').filter((l) => /^## (fact|preference|rule)/i.test(l)).length} 条记忆`,
          );
        }
      }

      return { success: true, ...result };
    } catch (err) {
      sendLog('error', '🧠 memory:init 失败', (err as Error).message);
      return { success: false, error: (err as Error).message, ...result };
    }
  });
}
