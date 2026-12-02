/**
 * OBSERVING 状态：工具结果裁剪、归档、诊断、检查点与压缩触发。
 */

import { state } from '../../../state/state.js';
import type { ChatSession, LoopContext, OllamaMessage } from '../../../types.js';
import { logInfo, logWarn } from '../../log-service.js';
import { getEffectiveNumCtx } from '../../../components/model-bar.js';
import {
  calculateContextStats,
  recordTokenUsage,
  mergeConsecutiveMessages,
  generateTokenReport,
  formatTokenReport,
  createCheckpoint,
} from '../../context-manager.js';
import {
  compactOldToolResult,
  collectDiagnostics,
  formatDiagnosticsReport,
  smartTruncateByToolType,
} from '../../agent-safety.js';
import { recordIteration } from '../../agent-metrics.js';
import { executeHooks } from '../../hooks.js';
import { isAborted } from '../runtime.js';
import { S, transition } from '../state.js';
import { ensureToolResultEnvelope } from '../../tool-result-envelope.js';
import {
  HARNESS_BUDGET,
  getToolMessageLimit,
  getToolTruncateLimit,
  shouldMergeConsecutive,
} from '../harness-budget.js';

export async function handleObserving(ctx: LoopContext, _currentSession: ChatSession | null): Promise<void> {
  if (isAborted(ctx.runId)) return;
  const numCtx = getEffectiveNumCtx();
  let ctxStats = calculateContextStats(ctx.messages, numCtx);
  const initialPressure = ctxStats.pressureInfo;

  {
    const maxToolMsgs = getToolMessageLimit(initialPressure.level);
    const toolIndices: number[] = [];
    for (let i = 0; i < ctx.messages.length; i++) {
      if (ctx.messages[i].role === 'tool') toolIndices.push(i);
    }
    if (toolIndices.length > maxToolMsgs) {
      const toRemoveToolIndices = new Set(toolIndices.slice(0, toolIndices.length - maxToolMsgs));
      const toRemove = new Set<number>(toRemoveToolIndices);
      const toStripToolCalls = new Set<number>();
      const toRewriteToolCalls = new Map<number, NonNullable<OllamaMessage['tool_calls']>>();

      for (let i = 0; i < ctx.messages.length; i++) {
        const msg = ctx.messages[i];
        if (msg.role === 'assistant' && msg.tool_calls?.length) {
          const followingToolIndices: number[] = [];
          for (let j = i + 1; j < ctx.messages.length && ctx.messages[j].role === 'tool'; j++) {
            followingToolIndices.push(j);
          }
          if (followingToolIndices.length === 0) continue;
          const removedCount = followingToolIndices.filter((idx) => toRemoveToolIndices.has(idx)).length;
          const allRemoved = removedCount === followingToolIndices.length;
          const someRemoved = removedCount > 0 && !allRemoved;
          if (allRemoved) {
            if (msg.content && msg.content.trim()) toStripToolCalls.add(i);
            else toRemove.add(i);
          } else if (someRemoved) {
            // 只删除被移除结果对应的 tool_calls，保留剩余结果的配对。
            const keptCalls = msg.tool_calls.filter((_, pos) => {
              const toolIndex = followingToolIndices[pos];
              return toolIndex === undefined || !toRemoveToolIndices.has(toolIndex);
            });
            toRewriteToolCalls.set(i, keptCalls);
          }
        }
      }

      for (const idx of toStripToolCalls) {
        const msg = ctx.messages[idx];
        const newMsg: OllamaMessage = { ...msg };
        delete newMsg.tool_calls;
        ctx.messages[idx] = newMsg;
      }

      for (const [idx, calls] of toRewriteToolCalls) {
        const msg = ctx.messages[idx];
        if (calls.length > 0) {
          ctx.messages[idx] = { ...msg, tool_calls: calls };
        } else {
          const newMsg: OllamaMessage = { ...msg };
          delete newMsg.tool_calls;
          ctx.messages[idx] = newMsg;
          if (!msg.content || !msg.content.trim()) toRemove.add(idx);
        }
      }

      if (toRemove.size > 0) ctx.messages = ctx.messages.filter((_, idx) => !toRemove.has(idx));

      logInfo(
        `R91: 工具消息裁剪: ${toRemoveToolIndices.size} 条旧 tool 结果已移除, ${toRemove.size - toRemoveToolIndices.size} 条空 assistant 删除, ${toStripToolCalls.size} 条 assistant 移除 tool_calls, ${toRewriteToolCalls.size} 条 assistant 精简 tool_calls (压力:${initialPressure.level}, 保留上限 ${maxToolMsgs} 条)`,
      );
    }
  }

  ctx.prevToolCalls = [...ctx.toolCalls];

  // 工具消息裁剪后重新计算压力；后续所有策略必须使用最新压力，不能复用裁剪前的快照。
  ctxStats = calculateContextStats(ctx.messages, numCtx);
  const pressureInfo = ctxStats.pressureInfo;
  recordTokenUsage(ctxStats.contentTokens, numCtx);

  if (ctxStats.compressDecision.shouldCompress && ctxStats.compressDecision.urgency === 'high') {
    logWarn(`R53: 主动压缩触发 — ${ctxStats.compressDecision.reason}`);
    transition(ctx, S.COMPRESSING);
    return;
  }

  if (ctx.loopCount >= HARNESS_BUDGET.archiveStartLoop && ctx.loopCount % HARNESS_BUDGET.archiveInterval === 0) {
    const compactBefore = ctx.messages.length - HARNESS_BUDGET.archiveReserveTailMessages;
    let compactedCount = 0;
    for (let i = 0; i < ctx.messages.length && i < compactBefore; i++) {
      const m = ctx.messages[i];
      if (
        m.role === 'tool' &&
        m.content &&
        m.content.length > HARNESS_BUDGET.archiveMinChars &&
        !m.content.includes('[工具结果已归档')
      ) {
        ctx.messages[i] = compactOldToolResult(m);
        compactedCount++;
      }
    }
    if (compactedCount > 0) logInfo(`R51: 工具结果归档: ${compactedCount} 条旧结果已精简为引用`);
  }

  if (ctx.loopCount > 0 && ctx.loopCount % HARNESS_BUDGET.diagnosticsInterval === 0) {
    try {
      const diag = collectDiagnostics();
      logInfo('R112: 诊断报告\n' + formatDiagnosticsReport(diag));
      const tokenReport = generateTokenReport(getEffectiveNumCtx());
      logInfo('R100: ' + formatTokenReport(tokenReport));
    } catch {
      /* 诊断失败不影响主流程 */
    }
  }

  if (ctx.loopCount > 0 && ctx.loopCount % HARNESS_BUDGET.checkpointInterval === 0) {
    try {
      const taskGoal =
        ctx.userGoal ||
        state.get<string>('_lastUserMessage', '') ||
        ctx.messages.find((m) => m.role === 'user')?.content ||
        '';
      createCheckpoint(ctx.loopCount, ctx.state, ctx.messages, ctx.allToolRecords.length, taskGoal.slice(0, 200));
    } catch {
      /* 检查点创建失败不影响主流程 */
    }
  }

  recordIteration(ctx);
  executeHooks('post_iteration', ctx, { iterationIndex: ctx.loopCount }).catch((err) =>
    logWarn('post_iteration hook 异常', String(err)),
  );

  if (ctx.loopCount >= HARNESS_BUDGET.truncateStartLoop && ctx.loopCount % HARNESS_BUDGET.truncateInterval === 0) {
    if (pressureInfo.level === 'high' || pressureInfo.level === 'critical') {
      const maxLen = getToolTruncateLimit(pressureInfo.level);
      const truncateBefore = ctx.messages.length - HARNESS_BUDGET.truncateReserveTailMessages;
      let truncatedCount = 0;
      for (let i = 0; i < ctx.messages.length && i < truncateBefore; i++) {
        const m = ctx.messages[i];
        if (m.role === 'tool' && m.content && m.content.length > maxLen) {
          ctx.messages[i] = {
            ...m,
            content: ensureToolResultEnvelope(
              m.tool_name || 'unknown',
              m.content,
              smartTruncateByToolType(m.tool_name || 'unknown', m.content, maxLen),
            ),
          };
          truncatedCount++;
        }
      }
      if (truncatedCount > 0) {
        logInfo(`R95: 工具结果按类型截断: ${truncatedCount} 条, 压力 ${pressureInfo.level}, 阈值 ${maxLen} 字符`);
      }
    }
  }

  if (ctx.loopCount >= HARNESS_BUDGET.ephemeralStartLoop && ctx.loopCount % HARNESS_BUDGET.ephemeralInterval === 0) {
    if (ctxStats.usageRatio > HARNESS_BUDGET.ephemeralUsageSkipRatio) {
      logInfo(`ephemeral 清理跳过: 上下文使用率 ${(ctxStats.usageRatio * 100).toFixed(0)}%, 压缩即将触发`);
    } else {
      const PRESERVE_PATTERNS = [/系统提示.*连续.*轮调用相同的工具/];
      let removed = 0;
      ctx.messages = ctx.messages.filter((m) => {
        if (m.ephemeral) {
          if (PRESERVE_PATTERNS.some((p) => p.test(m.content || ''))) return true;
          removed++;
          return false;
        }
        return true;
      });
      if (removed > 0) logInfo(`ephemeral 清理: ${removed} 条临时消息已移除`);
    }
  }

  if (shouldMergeConsecutive(pressureInfo.level)) {
    ctx.messages = mergeConsecutiveMessages(ctx.messages);
  }

  if (ctxStats.compressDecision.shouldCompress) {
    logWarn(`R98: 压缩触发 (${ctxStats.compressDecision.urgency}) — ${ctxStats.compressDecision.reason}`);
    transition(ctx, S.COMPRESSING);
    return;
  }

  transition(ctx, S.REFLECTING);
}
