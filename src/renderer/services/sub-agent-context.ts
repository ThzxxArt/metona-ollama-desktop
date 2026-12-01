/**
 * 子代理上下文预算：保留 system + task，删除最旧的 assistant/tool 组。
 */

import { estimateTokens } from './context/tokenizer.js';
import type { ToolCall } from '../types.js';

export interface SubAgentMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

/** 使用 num_ctx 的 80% 作为软预算，留出输出空间。 */
export const SUB_AGENT_CONTEXT_BUDGET_RATIO = 0.8;

/** 至少保留最近 2 组工具往返，维持当前任务连续性。 */
const MIN_KEEP_GROUPS = 2;

function messageTokens(message: SubAgentMessage): number {
  let tokens = estimateTokens(message.content || '');
  if (message.tool_calls?.length) {
    tokens += estimateTokens(JSON.stringify(message.tool_calls.map((call) => call.function.arguments)));
  }
  return tokens;
}

/**
 * 超过预算时从最旧的 assistant/tool 组开始删除。
 * system（index 0）与初始 task（index 1）永不删除。
 * 返回删除的消息条数。
 */
export function trimSubAgentMessages(messages: SubAgentMessage[], numCtx: number): number {
  if (!Number.isFinite(numCtx) || numCtx <= 0 || messages.length <= 3) return 0;
  const budget = Math.floor(numCtx * SUB_AGENT_CONTEXT_BUDGET_RATIO);
  if (budget <= 0) return 0;

  const totalTokens = (): number => messages.reduce((sum, message) => sum + messageTokens(message), 0);

  let removed = 0;
  while (totalTokens() > budget) {
    const groups: Array<{ start: number; end: number }> = [];
    for (let i = 2; i < messages.length; ) {
      const start = i;
      i += 1;
      while (i < messages.length && messages[i].role === 'tool') i += 1;
      groups.push({ start, end: i });
    }

    if (groups.length <= MIN_KEEP_GROUPS) break;
    const first = groups[0];
    const count = first.end - first.start;
    messages.splice(first.start, count);
    removed += count;
  }

  return removed;
}
