import { describe, it, expect } from 'vitest';
import {
  isMutatingRecord,
  isVerificationRecord,
  needsVerification,
  findRepeatedFailure,
  buildFailureNudge,
  REPEATED_FAILURE_THRESHOLD,
} from '../src/renderer/services/agent/harness-policy.js';
import type { ToolCallRecord } from '../src/renderer/types.js';

function record(
  name: string,
  args: Record<string, unknown> = {},
  status: ToolCallRecord['status'] = 'success',
  error?: string,
): ToolCallRecord {
  return {
    name,
    arguments: args,
    result: status === 'success' ? { success: true } : { success: false, error },
    status,
    timestamp: 1,
  };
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

  it('spawn_task 按权限判断是否修改工作区', () => {
    expect(isMutatingRecord(record('spawn_task', { task: 'x' }))).toBe(false);
    expect(isMutatingRecord(record('spawn_task', { task: 'x', permission: 'readonly' }))).toBe(false);
    expect(isMutatingRecord(record('spawn_task', { task: 'x', permission: 'limited_write' }))).toBe(true);
    expect(isMutatingRecord(record('spawn_task', { task: 'x', permission: 'full_write' }))).toBe(true);
    expect(isMutatingRecord(record('spawn_task', { permission: 'full_write' }, 'error'))).toBe(false);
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

  it('写权限子代理后没有验证时触发', () => {
    expect(needsVerification([record('spawn_task', { task: 'x', permission: 'full_write' })])).toBe(true);
    expect(
      needsVerification([
        record('spawn_task', { task: 'x', permission: 'limited_write' }),
        record('read_file', { path: 'a' }),
      ]),
    ).toBe(false);
    expect(needsVerification([record('spawn_task', { task: 'x', permission: 'readonly' })])).toBe(false);
    expect(needsVerification([record('spawn_task', { task: 'x' })])).toBe(false);
  });
});

describe('harness-policy — 重复失败判定', () => {
  const failedRead = (path = 'a') => record('read_file', { path }, 'error', 'ENOENT: no such file');

  it('默认阈值为 2', () => {
    expect(REPEATED_FAILURE_THRESHOLD).toBe(2);
  });

  it('相同工具相同参数连续失败两次时返回摘要', () => {
    const result = findRepeatedFailure([failedRead(), failedRead()]);
    expect(result).toMatchObject({ name: 'read_file', count: 2, error: 'ENOENT: no such file' });
  });

  it('只失败一次不触发', () => {
    expect(findRepeatedFailure([failedRead()])).toBeNull();
    expect(findRepeatedFailure([])).toBeNull();
  });

  it('成功后清零，失败→成功→失败不算连续', () => {
    expect(findRepeatedFailure([failedRead(), record('read_file', { path: 'a' }), failedRead()])).toBeNull();
  });

  it('达到阈值后成功会清零，不返回过期失败', () => {
    expect(findRepeatedFailure([failedRead(), failedRead(), record('read_file', { path: 'a' })])).toBeNull();
    expect(
      findRepeatedFailure([failedRead(), failedRead(), record('read_file', { path: 'a' }), failedRead(), failedRead()]),
    ).toMatchObject({ count: 2 });
  });

  it('不同参数或不同工具不合并', () => {
    expect(findRepeatedFailure([failedRead('a'), failedRead('b')])).toBeNull();
    expect(
      findRepeatedFailure([
        record('read_file', { path: 'a' }, 'error', 'x'),
        record('list_directory', { path: 'a' }, 'error', 'x'),
      ]),
    ).toBeNull();
  });

  it('cancelled 与 success 不计入失败', () => {
    expect(
      findRepeatedFailure([
        record('run_command', { command: 'rm -rf build' }, 'cancelled'),
        record('run_command', { command: 'rm -rf build' }, 'cancelled'),
      ]),
    ).toBeNull();
    expect(
      findRepeatedFailure([record('read_file', { path: 'a' }), record('read_file', { path: 'a' }, 'error', 'x')]),
    ).toBeNull();
  });

  it('阈值可覆盖为 3', () => {
    expect(findRepeatedFailure([failedRead(), failedRead()], 3)).toBeNull();
    expect(findRepeatedFailure([failedRead(), failedRead(), failedRead()], 3)).toMatchObject({ count: 3 });
  });

  it('恢复提示包含工具名、失败次数与最后错误', () => {
    const nudge = buildFailureNudge({ name: 'read_file', count: 2, error: 'ENOENT' });
    expect(nudge).toContain('[Harness 失败恢复]');
    expect(nudge).toContain('read_file');
    expect(nudge).toContain('2 次');
    expect(nudge).toContain('ENOENT');
    expect(nudge).toContain('不要原样重试');
  });
});
