/**
 * Harness 运行时策略：工具调用之后的验证闭环与失败恢复。
 *
 * 提示词要求“修改后必须验证”“失败最多重试 2 次”，但模型可能直接结束或原样重试。
 * 这里提供可测试的判定：
 * - 最后一次成功修改/命令之后，是否有成功验证调用；
 * - 相同工具 + 相同参数是否连续失败达到阈值；
 * - 命中后只注入一次继续提示，要求换方案或说明阻塞。
 */

import type { ToolCallRecord } from '../../types.js';
import { stableStringify } from '../../utils/utils.js';

const MUTATING_TOOLS = new Set([
  'write_file',
  'edit_file',
  'delete_file',
  'file_transfer',
  'download_file',
  'compress',
]);

const SPAWN_TASK_WRITE_PERMISSIONS = new Set(['limited_write', 'full_write']);

const VERIFICATION_TOOLS = new Set(['read_file', 'diff', 'search_files', 'list_directory']);

/** 命令型验证：测试、构建、检查、git 只读状态。 */
const VERIFICATION_COMMAND_RE =
  /(^|\s)(npm|pnpm|yarn|bun)\s+(run\s+)?(test|build|lint|typecheck|check)\b|\b(vitest|jest|pytest|cargo\s+test|go\s+test|tsc|eslint|prettier\s+--check)\b|\bgit\s+(status|diff|log)\b/i;

function gitAction(record: ToolCallRecord): string {
  return String(record.arguments?.action || '').toLowerCase();
}

/** 该调用是否改变了工作区/执行了命令。 */
export function isMutatingRecord(record: ToolCallRecord): boolean {
  if (record.status !== 'success') return false;
  if (MUTATING_TOOLS.has(record.name)) return true;
  if (record.name === 'spawn_task') {
    // 子代理可能写文件；readonly 不触发验证，默认权限也是 readonly。
    return SPAWN_TASK_WRITE_PERMISSIONS.has(String(record.arguments?.permission || 'readonly'));
  }
  if (record.name === 'git') {
    return !['status', 'diff', 'log'].includes(gitAction(record));
  }
  if (record.name === 'run_command') {
    const command = String(record.arguments?.command || '');
    return !VERIFICATION_COMMAND_RE.test(command);
  }
  return false;
}

/** 该调用是否构成一次有效验证。 */
export function isVerificationRecord(record: ToolCallRecord): boolean {
  if (record.status !== 'success') return false;
  if (VERIFICATION_TOOLS.has(record.name)) return true;
  if (record.name === 'git') {
    return ['status', 'diff', 'log'].includes(gitAction(record));
  }
  if (record.name === 'run_command') {
    return VERIFICATION_COMMAND_RE.test(String(record.arguments?.command || ''));
  }
  return false;
}

/**
 * 是否存在“修改后未验证”的缺口。
 * 只检查最后一次成功修改之后的调用，避免历史修改导致每轮都提醒。
 */
export function needsVerification(records: ToolCallRecord[]): boolean {
  let lastMutation = -1;
  for (let i = 0; i < records.length; i++) {
    if (isMutatingRecord(records[i])) lastMutation = i;
  }
  if (lastMutation < 0) return false;
  for (let i = lastMutation + 1; i < records.length; i++) {
    if (isVerificationRecord(records[i])) return false;
  }
  return true;
}

export const VERIFICATION_NUDGE =
  '[Harness 验证检查] 你在本轮修改了文件或执行了命令，但还没有验证结果。请先用 read_file / diff / 测试命令确认输出；如果确实无法验证，请明确说明“未验证”，再给出最终答复。';

// ── Harness 失败恢复 ──

/** 相同工具 + 相同参数连续失败达到该次数后提醒换方案。 */
export const REPEATED_FAILURE_THRESHOLD = 2;

export interface RepeatedFailure {
  name: string;
  count: number;
  error: string;
}

function failureKey(record: ToolCallRecord): string {
  return `${record.name}:${stableStringify(record.arguments)}`;
}

/**
 * 找出相同工具 + 相同参数连续失败达到阈值的调用。
 *
 * - 仅统计 status === 'error'；cancelled/pending 不算失败。
 * - 同一签名成功后清零，避免把“失败→成功→再失败”误判为连续失败。
 * - 不同参数、不同工具互不影响。
 */
export function findRepeatedFailure(
  records: ToolCallRecord[],
  threshold = REPEATED_FAILURE_THRESHOLD,
): RepeatedFailure | null {
  if (threshold <= 0) return null;
  const streaks = new Map<string, RepeatedFailure>();

  for (const record of records) {
    const key = failureKey(record);
    if (record.status === 'success') {
      streaks.delete(key);
      continue;
    }
    if (record.status !== 'error') continue;

    const current = streaks.get(key);
    if (current) {
      current.count++;
      current.error = record.result?.error || current.error;
    } else {
      streaks.set(key, { name: record.name, count: 1, error: record.result?.error || '' });
    }
  }

  let found: RepeatedFailure | null = null;
  for (const entry of streaks.values()) {
    if (entry.count >= threshold && (!found || entry.count > found.count)) found = entry;
  }
  return found;
}

export function buildFailureNudge(failure: RepeatedFailure): string {
  const detail = failure.error ? ` 最后错误：${failure.error.slice(0, 300)}` : '';
  return `[Harness 失败恢复] 工具 ${failure.name} 使用相同参数已连续失败 ${failure.count} 次。${detail}不要原样重试；请阅读错误并更换参数/方案，或明确说明阻塞后再结束。`;
}
