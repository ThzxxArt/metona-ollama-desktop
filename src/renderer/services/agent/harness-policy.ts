/**
 * Harness 运行时策略：工具调用之后的验证闭环。
 *
 * 提示词要求“修改后必须验证”，但模型可能直接结束。这里提供可测试的判定：
 * - 最后一次成功修改/命令之后，是否有成功验证调用；
 * - 没有则注入一次继续提示，要求先验证再结束。
 */

import type { ToolCallRecord } from '../../types.js';

const MUTATING_TOOLS = new Set([
  'write_file',
  'edit_file',
  'delete_file',
  'file_transfer',
  'download_file',
  'compress',
]);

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
