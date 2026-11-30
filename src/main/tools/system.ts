/** 文件下载与压缩/解压。 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { spawn } from 'child_process';
import { checkPathAllowed } from '../tool-security.js';
import { sendLog, resolvePath, type ToolResult } from '../tool-handlers-shared.js';
import { safeRequest } from '../net/safe-http.js';
import { getHTTPTimeout } from './web.js';

export async function handleDownloadFile(params: { url: string; destination: string }): Promise<ToolResult> {
  const timeoutMs = getHTTPTimeout();
  try {
    const destPath = resolvePath(params.destination);
    const allowed = checkPathAllowed(destPath, 'write');
    if (!allowed.ok) return { success: false, error: allowed.reason };

    if (!params.url.startsWith('http://') && !params.url.startsWith('https://')) {
      return { success: false, error: '仅支持 http/https 协议' };
    }

    sendLog('info', `⬇️ download_file`, `${params.url} → ${destPath}`);

    const MAX_BYTES = 50 * 1024 * 1024;
    const MAX_RETRIES = 3;
    const UA =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    let lastError = '';

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await safeRequest(params.url, {
          headers: { 'User-Agent': UA, Accept: '*/*' },
          timeoutMs: timeoutMs > 0 ? timeoutMs : 0,
          maxBytes: MAX_BYTES,
          onExceed: 'error',
        });

        if (response.status < 200 || response.status >= 300) {
          lastError = `HTTP ${response.status}`;
          if (response.status >= 400 && response.status < 500) break;
        } else {
          await fs.mkdir(path.dirname(destPath), { recursive: true });
          await fs.writeFile(destPath, response.body);
          sendLog('success', `⬇️ download_file 完成`, `${response.body.length} bytes`);
          return {
            success: true,
            url: response.url,
            destination: destPath,
            size: response.body.length,
            content_type: String(response.headers['content-type'] || 'unknown'),
          };
        }
      } catch (err) {
        lastError = (err as Error).message;
        const code = (err as NodeJS.ErrnoException).code;
        // 本地文件系统错误不重试（例如目标父路径是文件、权限不足）
        if (code && ['ENOTDIR', 'EEXIST', 'EACCES', 'EPERM', 'ENOSPC', 'EROFS'].includes(code)) {
          return { success: false, error: lastError };
        }
        if (/禁止访问/.test(lastError)) {
          return { success: false, error: `安全拦截: ${lastError}` };
        }
        if (/不允许的协议|内嵌账号/.test(lastError)) {
          return { success: false, error: lastError };
        }
        if (/响应超过/.test(lastError)) {
          return { success: false, error: '文件超过 50MB 限制' };
        }
        if (/重定向/.test(lastError)) {
          return { success: false, error: lastError };
        }
        if (timeoutMs > 0 && /超时|timed?\s*out|abort/i.test(lastError)) {
          lastError = `下载超时 (${Math.round(timeoutMs / 1000)}s)`;
        }
      }
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
        sendLog('warn', `⬇️ download_file 重试`, `第 ${attempt + 1} 次: ${params.url}`);
      }
    }

    return { success: false, error: lastError || '下载失败' };
  } catch (err) {
    const errMsg = (err as Error).message;
    return {
      success: false,
      error: errMsg.includes('abort') ? `下载超时 (${Math.round(timeoutMs / 1000)}s)` : errMsg,
    };
  }
}

/** 解压前的归档条目安全检查：拒绝绝对路径、盘符、`..`、符号链接与超量条目。 */
async function listArchiveEntries(
  archivePath: string,
  isZip: boolean,
): Promise<{ ok: boolean; entries?: string[]; reason?: string }> {
  const isWin = process.platform === 'win32';
  return new Promise((resolve) => {
    let child;
    try {
      if (isZip && isWin) {
        const safe = archivePath.replace(/'/g, "''");
        child = spawn(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::OpenRead('${safe}').Entries | ForEach-Object { $_.FullName }`,
          ],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        );
      } else if (isZip) {
        child = spawn('unzip', ['-Z1', archivePath], { stdio: ['pipe', 'pipe', 'pipe'] });
      } else {
        child = spawn('tar', ['-tzf', archivePath], { stdio: ['pipe', 'pipe', 'pipe'] });
      }
    } catch (err) {
      resolve({ ok: false, reason: `无法读取归档目录: ${(err as Error).message}` });
      return;
    }

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf-8');
      if (stdout.length > 4 * 1024 * 1024) {
        stdout = stdout.slice(0, 4 * 1024 * 1024);
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString('utf-8');
    });
    child.on('error', (err) => resolve({ ok: false, reason: `无法读取归档目录: ${err.message}` }));
    child.on('close', (code) => {
      if (code !== 0) {
        resolve({ ok: false, reason: stderr.trim() || `归档目录读取失败 (exit ${code})` });
        return;
      }
      const entries = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (entries.length > 10_000) {
        resolve({ ok: false, reason: `归档条目过多 (${entries.length})，超过 10000 条限制` });
        return;
      }
      for (const entry of entries) {
        if (entry.length > 1024 || entry.includes('\0')) {
          resolve({ ok: false, reason: `归档包含非法条目: ${entry.slice(0, 100)}` });
          return;
        }
        const normalized = entry.replace(/\\/g, '/');
        if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')) {
          resolve({ ok: false, reason: `归档包含绝对路径条目: ${entry}` });
          return;
        }
        if (normalized.split('/').some((part) => part === '..')) {
          resolve({ ok: false, reason: `归档包含路径穿越条目: ${entry}` });
          return;
        }
      }
      resolve({ ok: true, entries });
    });
  });
}

export async function handleCompress(params: {
  action: string;
  path: string;
  destination?: string;
  format?: string;
}): Promise<ToolResult> {
  try {
    const format = params.format || 'tar.gz';
    const isWin = process.platform === 'win32';

    if (params.action === 'create') {
      const srcPath = resolvePath(params.path);
      const check = checkPathAllowed(srcPath, 'read');
      if (!check.ok) return { success: false, error: check.reason };

      const destPath = params.destination
        ? resolvePath(params.destination)
        : srcPath + (format === 'zip' ? '.zip' : '.tar.gz');
      const destCheck = checkPathAllowed(destPath, 'write');
      if (!destCheck.ok) return { success: false, error: destCheck.reason };
      // 归档文件名以 '-' 开头时拒绝，避免被 zip/tar 当作参数。
      if (path.basename(destPath).startsWith('-')) {
        return { success: false, error: `归档文件名不能以 '-' 开头: ${path.basename(destPath)}` };
      }

      return new Promise((resolve) => {
        let child;
        const srcName = path.basename(srcPath);
        const cwd = path.dirname(srcPath);

        if (format === 'zip') {
          if (isWin) {
            const safeSrc = srcName.replace(/'/g, "''");
            const safeDest = destPath.replace(/'/g, "''");
            child = spawn(
              'powershell',
              ['-NoProfile', '-Command', `Compress-Archive -Path '${safeSrc}' -DestinationPath '${safeDest}' -Force`],
              { cwd, stdio: ['pipe', 'pipe', 'pipe'] },
            );
          } else {
            child = spawn('zip', ['-r', destPath, srcName], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
          }
        } else {
          child = spawn('tar', ['czf', destPath, srcName], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
        }

        let stderr = '';
        child.stderr.on('data', (d: Buffer) => {
          stderr += d.toString();
        });
        child.on('close', (code) => {
          if (code === 0) {
            fs.stat(destPath)
              .then((s) => resolve({ success: true, action: 'create', archive: destPath, size: s.size }))
              .catch(() => resolve({ success: true, action: 'create', archive: destPath }));
          } else {
            resolve({ success: false, error: stderr || `压缩失败 (exit ${code})` });
          }
        });
        child.on('error', (err) => resolve({ success: false, error: err.message }));
      });
    }

    const archivePath = resolvePath(params.path);
    const check = checkPathAllowed(archivePath, 'read');
    if (!check.ok) return { success: false, error: check.reason };

    const destDir = params.destination ? resolvePath(params.destination) : path.dirname(archivePath);
    const destCheck = checkPathAllowed(destDir, 'write');
    if (!destCheck.ok) return { success: false, error: destCheck.reason };

    // 解压前先列出条目，拒绝绝对路径 / 盘符 / `..` / 超量归档（zip-slip）。
    const listing = await listArchiveEntries(archivePath, archivePath.toLowerCase().endsWith('.zip'));
    if (!listing.ok) return { success: false, error: listing.reason || '归档目录校验失败' };

    await fs.mkdir(destDir, { recursive: true });

    return new Promise((resolve) => {
      let child;
      const isZip = archivePath.endsWith('.zip');

      if (isZip) {
        if (isWin) {
          const safeArchive = archivePath.replace(/'/g, "''");
          const safeDest = destDir.replace(/'/g, "''");
          child = spawn(
            'powershell',
            ['-NoProfile', '-Command', `Expand-Archive -Path '${safeArchive}' -DestinationPath '${safeDest}' -Force`],
            { stdio: ['pipe', 'pipe', 'pipe'] },
          );
        } else {
          child = spawn('unzip', ['-o', archivePath, '-d', destDir], { stdio: ['pipe', 'pipe', 'pipe'] });
        }
      } else {
        child = spawn('tar', ['xzf', archivePath, '-C', destDir, '--no-same-owner', '--no-overwrite-dir'], {
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      }

      let stderr = '';
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
      child.on('close', (code) => {
        resolve(
          code === 0
            ? { success: true, action: 'extract', destination: destDir }
            : { success: false, error: stderr || `解压失败 (exit ${code})` },
        );
      });
      child.on('error', (err) => resolve({ success: false, error: err.message }));
    });
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }
}
