import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  runWithRetry,
  sleepWithAbort,
  isAbortError,
  LLM_RETRY_POLICY,
  type RetryPolicy,
} from '../src/renderer/services/agent/request-supervisor.js';

const fastPolicy: RetryPolicy = {
  maxRetries: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 4_000,
  totalBudgetMs: 60_000,
};

afterEach(() => {
  vi.useRealTimers();
});

describe('request-supervisor — 重试与中止', () => {
  it('按指数退避重试并最终成功', async () => {
    vi.useFakeTimers();
    const attempt = vi.fn(async (_signal: AbortSignal, index: number) => {
      if (index < 2) throw new Error('ECONNRESET');
      return 'ok';
    });
    const promise = runWithRetry(fastPolicy, undefined, attempt);
    await vi.advanceTimersByTimeAsync(1_000 + 2_000);
    await expect(promise).resolves.toBe('ok');
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('用户中止后退避立即结束，不再发起 attempt', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const attempt = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const promise = runWithRetry(fastPolicy, controller.signal, attempt);
    const assertion = expect(promise).rejects.toSatisfy(isAbortError);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempt).toHaveBeenCalledTimes(1);
    controller.abort();
    await assertion;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('attempt 收到与用户信号联动的子 controller', async () => {
    const controller = new AbortController();
    let attemptSignal: AbortSignal | null = null;
    const promise = runWithRetry(fastPolicy, controller.signal, async (signal) => {
      attemptSignal = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    });
    await Promise.resolve();
    controller.abort();
    await expect(promise).rejects.toSatisfy(isAbortError);
    expect(attemptSignal?.aborted).toBe(true);
  });

  it('classify 判定不可重试时立即抛错', async () => {
    const attempt = vi.fn(async () => {
      throw new Error('401 unauthorized');
    });
    await expect(runWithRetry(fastPolicy, undefined, attempt, () => ({ retryable: false }))).rejects.toThrow('401');
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('总预算耗尽后不再等待', async () => {
    vi.useFakeTimers();
    const budgetPolicy: RetryPolicy = { ...fastPolicy, totalBudgetMs: 1_500 };
    const attempt = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const promise = runWithRetry(budgetPolicy, undefined, attempt);
    const caught = expect(promise).rejects.toThrow('ECONNRESET');
    await vi.advanceTimersByTimeAsync(1_000);
    await caught;
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('sleepWithAbort 已中止信号立即拒绝', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sleepWithAbort(1000, controller.signal)).rejects.toSatisfy(isAbortError);
  });

  it('默认 LLM 策略保持 5 次重试和 10 分钟预算', () => {
    expect(LLM_RETRY_POLICY.maxRetries).toBe(5);
    expect(LLM_RETRY_POLICY.totalBudgetMs).toBe(10 * 60_000);
  });

  it('启动前已中止时不调用 attempt', async () => {
    const controller = new AbortController();
    controller.abort();
    const attempt = vi.fn(async () => 'never');
    await expect(runWithRetry(fastPolicy, controller.signal, attempt)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(attempt).not.toHaveBeenCalled();
  });

  it('退避延迟不超过 maxDelayMs', async () => {
    vi.useFakeTimers();
    const policy: RetryPolicy = { maxRetries: 3, baseDelayMs: 1_000, maxDelayMs: 1_500, totalBudgetMs: 60_000 };
    const attempt = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const promise = runWithRetry(policy, undefined, attempt);
    const caught = expect(promise).rejects.toThrow('ECONNRESET');
    // 1000 + 1500 + 1500 = 4000ms；若未封顶会是 7000ms
    await vi.advanceTimersByTimeAsync(4_000);
    await caught;
    expect(attempt).toHaveBeenCalledTimes(4);
  });
});
