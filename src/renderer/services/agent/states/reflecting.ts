/**
 * REFLECTING 状态：工具循环继续/终止、记忆提取。
 */

import { state, KEYS } from '../../../state/state.js';
import type { OllamaAPI } from '../../../api/ollama.js';
import type { ChatSession, LoopContext } from '../../../types.js';
import { logInfo, logWarn } from '../../log-service.js';
import { executeHooks } from '../../hooks.js';
import { isAborted, scheduleMemoryExtraction } from '../runtime.js';
import { S, transition } from '../state.js';
import { makeStats } from '../stats.js';
import { needsVerification, VERIFICATION_NUDGE, findRepeatedFailure, buildFailureNudge } from '../harness-policy.js';
import type { AgentCallbacks } from '../types.js';

export async function handleReflecting(
  ctx: LoopContext,
  callbacks: AgentCallbacks,
  _currentSession: ChatSession | null,
): Promise<void> {
  if (isAborted(ctx.runId)) return;

  if (ctx.loopCount >= ctx.maxLoops) {
    logWarn('ReAct Agent Loop 达到最大迭代次数限制');
    ctx.loopFailed = true;
    callbacks.onDone(ctx.content || '（达到最大工具调用次数限制）', ctx.allToolRecords, makeStats(ctx));
    transition(ctx, S.TERMINATED);
    return;
  }

  // Harness：相同工具 + 相同参数连续失败，只提醒一次。
  // 必须在 toolCalls 分支之前检查，否则模型持续调用失败工具时永远不会触发。
  const repeatedFailure = ctx.failureNudged ? null : findRepeatedFailure(ctx.allToolRecords);
  if (repeatedFailure) {
    ctx.failureNudged = true;
    ctx.messages.push({ role: 'user', content: buildFailureNudge(repeatedFailure), ephemeral: true });
    logWarn(`工具连续失败 ${repeatedFailure.count} 次，注入一次 Harness 恢复提示`, repeatedFailure.name);
    transition(ctx, S.THINKING);
    return;
  }

  if (ctx.toolCalls.length > 0) {
    transition(ctx, S.THINKING);
    return;
  }

  // Harness：空响应只补一次继续提示。
  if (!ctx.content.trim() && !ctx.emptyResponseNudged) {
    ctx.emptyResponseNudged = true;
    ctx.messages.push({
      role: 'user',
      content:
        '[Harness] 上一轮没有返回可见内容。请根据当前上下文继续：要么调用必要工具，要么给出简洁的最终答复；不要重复空响应。',
      ephemeral: true,
    });
    logWarn('模型空响应，注入一次 Harness 继续提示');
    transition(ctx, S.THINKING);
    return;
  }

  // Harness：修改/命令执行后没有验证，只提醒一次。
  if (!ctx.verificationNudged && needsVerification(ctx.allToolRecords)) {
    ctx.verificationNudged = true;
    ctx.messages.push({ role: 'user', content: VERIFICATION_NUDGE, ephemeral: true });
    logWarn('修改后未验证，注入一次 Harness 验证提示');
    transition(ctx, S.THINKING);
    return;
  }

  // 最终仍无可见内容：标记为不完整 run，跳过会话摘要。
  if (!ctx.content.trim()) {
    ctx.loopFailed = true;
  }

  try {
    const hookResult = await executeHooks('pre_completion', ctx);
    if (!hookResult.allPassed) {
      const reasons = hookResult.results
        .filter((r) => !r.passed)
        .map((r) => r.message)
        .join('; ');
      logWarn(`pre_completion Hook 提示: ${reasons}`);
    }
  } catch {
    /* Hook 异常不影响主流程 */
  }

  logInfo('模型停止工具调用 → ReAct Agent Loop 结束');

  const memorySignal = state.get<AbortController | null>(KEYS.ABORT_CONTROLLER)?.signal;
  if (!memorySignal?.aborted && state.get<boolean>('memoryAutoExtract', true)) {
    const api = state.get<OllamaAPI>(KEYS.API);
    const model = state.get<string>('_defaultModel', '');
    const session = state.get<ChatSession | null>(KEYS.CURRENT_SESSION);
    const msgsForMemory = (session?.messages || ctx.messages)
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: m.content || '' }));
    const sessionId = ctx.sessionId;
    scheduleMemoryExtraction((signal) => {
      import('../../memory-service.js')
        .then(({ extractAndSaveMemories }) => {
          extractAndSaveMemories(msgsForMemory, api, model, signal, { sessionId }).catch(() => {});
        })
        .catch(() => {});
    });
  }

  callbacks.onDone(
    ctx.content || '（模型未返回内容）',
    ctx.allToolRecords.length > 0 ? ctx.allToolRecords : undefined,
    makeStats(ctx),
  );
  transition(ctx, S.TERMINATED);
}
