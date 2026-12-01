import { describe, it, expect } from 'vitest';
import {
  isMutatingRecord,
  isVerificationRecord,
  needsVerification,
} from '../src/renderer/services/agent/harness-policy.js';
import type { ToolCallRecord } from '../src/renderer/types.js';

function record(
  name: string,
  args: Record<string, unknown> = {},
  status: ToolCallRecord['status'] = 'success',
): ToolCallRecord {
  return { name, arguments: args, result: { success: status === 'success' }, status, timestamp: 1 };
}

describe('harness-policy — 修改与验证识别', () => {
  it('写文件/删除/下载/压缩视为修改', () => {
    for (const name of ['write_file', 'edit_file', 'delete_file', 'file_transfer', 'download_file', 'compress']) {
      expect(isMutatingRecord(record(name)), name).toBe(true);
    }
    expect(isMutatingRecord(record('write_file', {}, 'error'))).toBe(false);
  });

  it('run_command 根据命令区分修改与验证', () => {
    expect(isMutatingRecord(record('run_command', { command: 'rm -rf build' }))).toBe(true);
    expect(isMutatingRecord(record('run_command', { command: 'npm test' }))).toBe(false);
    expect(isVerificationRecord(record('run_command', { command: 'npm test' }))).toBe(true);
    expect(isVerificationRecord(record('run_command', { command: 'git diff' }))).toBe(true);
    expect(isVerificationRecord(record('run_command', { command: 'echo hi' }))).toBe(false);
  });

  it('git 只读动作视为验证，写动作视为修改', () => {
    for (const action of ['status', 'diff', 'log']) {
      expect(isVerificationRecord(record('git', { action }))).toBe(true);
      expect(isMutatingRecord(record('git', { action }))).toBe(false);
    }
    expect(isMutatingRecord(record('git', { action: 'commit' }))).toBe(true);
  });
});

describe('harness-policy — 验证缺口判定', () => {
  it('修改后没有验证返回 true', () => {
    expect(needsVerification([record('write_file', { path: 'a' })])).toBe(true);
    expect(needsVerification([record('edit_file', { path: 'a' })])).toBe(true);
  });

  it('修改后有 read_file/diff/list/search/测试命令返回 false', () => {
    const mutation = record('write_file', { path: 'a' });
    for (const verify of [
      record('read_file', { path: 'a' }),
      record('diff', { mode: 'file_vs_git_head' }),
      record('list_directory', { path: '.' }),
      record('search_files', { path: '.', query: 'x' }),
      record('run_command', { command: 'npm run typecheck' }),
      record('git', { action: 'diff' }),
    ]) {
      expect(needsVerification([mutation, verify]), verify.name).toBe(false);
    }
  });

  it('只有验证没有修改时不需要提醒', () => {
    expect(needsVerification([record('read_file', { path: 'a' })])).toBe(false);
    expect(needsVerification([])).toBe(false);
  });

  it('只检查最后一次修改之后的验证', () => {
    expect(
      needsVerification([
        record('write_file', { path: 'a' }),
        record('read_file', { path: 'a' }),
        record('edit_file', { path: 'a' }),
      ]),
    ).toBe(true);
    expect(
      needsVerification([
        record('write_file', { path: 'a' }),
        record('edit_file', { path: 'a' }),
        record('read_file', { path: 'a' }),
      ]),
    ).toBe(false);
  });

  it('失败的验证不算验证', () => {
    expect(needsVerification([record('write_file', { path: 'a' }), record('read_file', { path: 'a' }, 'error')])).toBe(
      true,
    );
  });
});
