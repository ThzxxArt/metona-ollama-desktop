/**
 * Agent Run Context — 每次 Agent Loop 的运行时所有权。
 *
 * 关键不变量：
 * - 同一时刻只有一个 active run；新 run 开始会中止旧 run。
 * - 旧 run 的 cleanup / snapshot / metrics / 子代理确认回调不得影响新 run。
 * - `runId` 与 `sessionId` 一起标识一次运行，所有状态写入都要校验所有权。
 */

import { state, KEYS } from '../../state/state.js';
import type { LoopState } from '../../types.js';

export interface AgentRun {
  runId: string;
  sessionId: string;
  abortController: AbortController;
  startedAt: number;
  state: LoopState;
  /** 子代理确认回调（与主 Agent 共用确认管线） */
  subAgentConfirmHandler: ((call: import('../../types.js').ToolCall) => Promise<boolean>) | null;
}

let _activeRun: AgentRun | null = null;
let _runSeq = 0;

function nextRunId(): string {
  _runSeq += 1;
  return `run-${Date.now().toString(36)}-${_runSeq}`;
}

export function beginRun(sessionId: string): AgentRun {
  // 新一轮开始：旧 run 必须立即失去所有权，并中止其网络请求。
  if (_activeRun) {
    try {
      _activeRun.abortController.abort();
    } catch {
      /* ignore */
    }
  }
  const run: AgentRun = {
    runId: nextRunId(),
    sessionId,
    abortController: new AbortController(),
    startedAt: Date.now(),
    state: 'INIT',
    subAgentConfirmHandler: null,
  };
  _activeRun = run;
  state.set(KEYS.ABORT_CONTROLLER, run.abortController);
  return run;
}

export function getActiveRun(): AgentRun | null {
  return _activeRun;
}

export function isActiveRun(runId: string | undefined | null): boolean {
  return !!runId && _activeRun?.runId === runId;
}

export function getRunSignal(runId?: string): AbortSignal | null {
  if (runId) return isActiveRun(runId) ? _activeRun!.abortController.signal : null;
  return _activeRun?.abortController.signal ?? null;
}

export function abortRun(runId: string): boolean {
  if (!isActiveRun(runId)) return false;
  try {
    _activeRun!.abortController.abort();
  } catch {
    /* ignore */
  }
  return true;
}

export function abortActiveRun(): boolean {
  if (!_activeRun) return false;
  return abortRun(_activeRun.runId);
}

/** 结束 run；只有当前 active run 才能清理全局状态。 */
export function endRun(runId: string): boolean {
  if (!isActiveRun(runId)) return false;
  const run = _activeRun!;
  try {
    run.abortController.abort();
  } catch {
    /* ignore */
  }
  if (state.get<AbortController | null>(KEYS.ABORT_CONTROLLER) === run.abortController) {
    state.set(KEYS.ABORT_CONTROLLER, null);
  }
  _activeRun = null;
  return true;
}

export function setRunState(runId: string, next: LoopState): boolean {
  if (!isActiveRun(runId)) return false;
  _activeRun!.state = next;
  return true;
}

export function setSubAgentConfirmHandlerForRun(
  runId: string,
  handler: ((call: import('../../types.js').ToolCall) => Promise<boolean>) | null,
): boolean {
  if (!isActiveRun(runId)) return false;
  _activeRun!.subAgentConfirmHandler = handler;
  return true;
}

export function getSubAgentConfirmHandlerForRun(
  runId?: string,
): ((call: import('../../types.js').ToolCall) => Promise<boolean>) | null {
  if (runId) return isActiveRun(runId) ? _activeRun!.subAgentConfirmHandler : null;
  return _activeRun?.subAgentConfirmHandler ?? null;
}

/** 测试/异常恢复用：清空所有权，不触发额外副作用。 */
export function resetRunContext(): void {
  _activeRun = null;
}
