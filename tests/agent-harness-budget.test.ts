import { describe, it, expect } from 'vitest';
import {
  HARNESS_BUDGET,
  getToolMessageLimit,
  getToolTruncateLimit,
  shouldMergeConsecutive,
} from '../src/renderer/services/agent/harness-budget.js';

describe('harness-budget — 工具消息上限', () => {
  it('压力越高保留的工具消息越少', () => {
    const low = getToolMessageLimit('low');
    const medium = getToolMessageLimit('medium');
    const high = getToolMessageLimit('high');
    const critical = getToolMessageLimit('critical');
    expect(low).toBeGreaterThan(medium);
    expect(medium).toBeGreaterThan(high);
    expect(high).toBeGreaterThan(critical);
    expect(critical).toBeGreaterThan(0);
  });

  it('未知压力回退到 low', () => {
    expect(getToolMessageLimit('unknown')).toBe(getToolMessageLimit('low'));
    expect(getToolMessageLimit('')).toBe(getToolMessageLimit('low'));
  });
});

describe('harness-budget — 工具结果截断阈值', () => {
  it('only high/critical 启用截断，critical 阈值更小', () => {
    expect(getToolTruncateLimit('low')).toBe(0);
    expect(getToolTruncateLimit('medium')).toBe(0);
    expect(getToolTruncateLimit('high')).toBeGreaterThan(0);
    expect(getToolTruncateLimit('critical')).toBeGreaterThan(0);
    expect(getToolTruncateLimit('critical')).toBeLessThan(getToolTruncateLimit('high'));
  });

  it('未知压力不截断', () => {
    expect(getToolTruncateLimit('unknown')).toBe(0);
  });
});

describe('harness-budget — 合并压力等级', () => {
  it('仅 medium/high 合并连续消息', () => {
    expect(shouldMergeConsecutive('medium')).toBe(true);
    expect(shouldMergeConsecutive('high')).toBe(true);
    expect(shouldMergeConsecutive('low')).toBe(false);
    expect(shouldMergeConsecutive('critical')).toBe(false);
    expect(shouldMergeConsecutive('unknown')).toBe(false);
  });
});

describe('harness-budget — 生命周期常量', () => {
  it('归档、诊断、检查点、截断、清理轮次单调且可审计', () => {
    expect(HARNESS_BUDGET.archiveStartLoop).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.archiveInterval).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.diagnosticsInterval).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.checkpointInterval).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.truncateStartLoop).toBeGreaterThanOrEqual(HARNESS_BUDGET.archiveStartLoop);
    expect(HARNESS_BUDGET.truncateInterval).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.ephemeralStartLoop).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.ephemeralInterval).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.ephemeralUsageSkipRatio).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.ephemeralUsageSkipRatio).toBeLessThan(1);
  });

  it('归档与截断都保留最近的尾部消息', () => {
    expect(HARNESS_BUDGET.archiveReserveTailMessages).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.truncateReserveTailMessages).toBeGreaterThan(0);
    expect(HARNESS_BUDGET.archiveMinChars).toBeGreaterThan(0);
  });
});
