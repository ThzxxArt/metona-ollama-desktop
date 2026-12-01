/**
 * Harness 上下文预算常量与压力分级。
 *
 * 把 observing 中散落的魔法数字集中到一处，并保证：
 * - 压力越高，保留的工具消息越少、截断阈值越低；
 * - 归档/诊断/检查点/临时消息清理的轮次策略可审计。
 */

export type ContextPressureLevel = 'low' | 'medium' | 'high' | 'critical';

const TOOL_MESSAGE_LIMITS: Record<ContextPressureLevel, number> = {
  low: 80,
  medium: 60,
  high: 40,
  critical: 30,
};

const TOOL_TRUNCATE_LIMITS: Record<ContextPressureLevel, number> = {
  low: 0,
  medium: 0,
  high: 5_000,
  critical: 3_000,
};

export const HARNESS_BUDGET = {
  /** 超过该轮次后，每 3 轮归档一次超长旧工具结果 */
  archiveStartLoop: 6,
  archiveInterval: 3,
  archiveMinChars: 1_500,
  archiveReserveTailMessages: 10,
  /** 诊断与 token 报告 */
  diagnosticsInterval: 15,
  /** 检查点 */
  checkpointInterval: 20,
  /** 长工具结果按压力截断 */
  truncateStartLoop: 11,
  truncateInterval: 5,
  truncateReserveTailMessages: 15,
  /** ephemeral 消息清理 */
  ephemeralStartLoop: 2,
  ephemeralInterval: 10,
  ephemeralUsageSkipRatio: 0.7,
  /** 达到这些压力时合并连续同角色消息 */
  mergePressureLevels: ['medium', 'high'] as const,
} as const;

export function getToolMessageLimit(level: ContextPressureLevel | string): number {
  return TOOL_MESSAGE_LIMITS[level as ContextPressureLevel] ?? TOOL_MESSAGE_LIMITS.low;
}

export function getToolTruncateLimit(level: ContextPressureLevel | string): number {
  return TOOL_TRUNCATE_LIMITS[level as ContextPressureLevel] ?? 0;
}

export function shouldMergeConsecutive(level: ContextPressureLevel | string): boolean {
  return (HARNESS_BUDGET.mergePressureLevels as readonly string[]).includes(level);
}
