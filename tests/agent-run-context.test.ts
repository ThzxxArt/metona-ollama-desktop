import { describe, it, expect, beforeEach } from 'vitest';
import { state, KEYS } from '../src/renderer/state/state.js';
import {
  beginRun,
  getActiveRun,
  isActiveRun,
  abortRun,
  abortActiveRun,
  endRun,
  getRunSignal,
  setRunState,
  setSubAgentConfirmHandlerForRun,
  getSubAgentConfirmHandlerForRun,
  resetRunContext,
} from '../src/renderer/services/agent/run-context.js';

beforeEach(() => {
  resetRunContext();
  state.set(KEYS.ABORT_CONTROLLER, null);
});

describe('run-context — 所有权', () => {
  it('beginRun 建立 active run 并写入全局 controller', () => {
    const run = beginRun('s1');
    expect(getActiveRun()).toBe(run);
    expect(isActiveRun(run.runId)).toBe(true);
    expect(state.get(KEYS.ABORT_CONTROLLER)).toBe(run.abortController);
  });

  it('新 run 中止旧 run，旧 run 不再拥有所有权', () => {
    const first = beginRun('s1');
    const second = beginRun('s2');
    expect(first.abortController.signal.aborted).toBe(true);
    expect(isActiveRun(first.runId)).toBe(false);
    expect(isActiveRun(second.runId)).toBe(true);
    expect(state.get(KEYS.ABORT_CONTROLLER)).toBe(second.abortController);
  });

  it('旧 run 的 endRun/abortRun 不影响新 run', () => {
    const first = beginRun('s1');
    const second = beginRun('s2');
    expect(endRun(first.runId)).toBe(false);
    expect(abortRun(first.runId)).toBe(false);
    expect(second.abortController.signal.aborted).toBe(false);
    expect(getActiveRun()).toBe(second);
    expect(endRun(second.runId)).toBe(true);
    expect(getActiveRun()).toBeNull();
    expect(state.get(KEYS.ABORT_CONTROLLER)).toBeNull();
  });

  it('子代理确认回调按 run 隔离', () => {
    const first = beginRun('s1');
    const handler = async (): Promise<boolean> => true;
    expect(setSubAgentConfirmHandlerForRun(first.runId, handler)).toBe(true);
    expect(getSubAgentConfirmHandlerForRun(first.runId)).toBe(handler);

    const second = beginRun('s2');
    expect(getSubAgentConfirmHandlerForRun(first.runId)).toBeNull();
    expect(setSubAgentConfirmHandlerForRun(first.runId, handler)).toBe(false);
    expect(getSubAgentConfirmHandlerForRun(second.runId)).toBeNull();
  });

  it('getRunSignal / abortActiveRun / setRunState 的所有权分支', () => {
    expect(getRunSignal()).toBeNull();
    expect(abortActiveRun()).toBe(false);

    const run = beginRun('s1');
    expect(getRunSignal()).toBe(run.abortController.signal);
    expect(getRunSignal(run.runId)).toBe(run.abortController.signal);
    expect(getRunSignal('missing')).toBeNull();
    expect(setRunState(run.runId, 'THINKING')).toBe(true);
    expect(run.state).toBe('THINKING');
    expect(setRunState('missing', 'THINKING')).toBe(false);

    expect(abortActiveRun()).toBe(true);
    expect(run.abortController.signal.aborted).toBe(true);
    expect(getRunSignal()).toBe(run.abortController.signal);
  });
});
