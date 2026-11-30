/**
 * Request Supervisor — 可中止的重试与退避。
 *
 * 核心修复：旧实现 `await new Promise(r => setTimeout(r, delay))` 不感知
 * AbortSignal，用户在退避期间点“停止”后仍会继续发起下一次请求。
 * 这里统一为每个 attempt 创建子 controller，退避使用可中止 sleep。
 */

export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  totalBudgetMs: number;
}

export const LLM_RETRY_POLICY: RetryPolicy = {
  maxRetries: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 16_000,
  totalBudgetMs: 10 * 60_000,
};

export const TOOL_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 1_000,
  maxDelayMs: 10_000,
  totalBudgetMs: 60_000,
};

export type AttemptClassifier = (error: unknown) => { retryable: boolean };

export function createAbortError(message = 'Aborted'): DOMException {
  return new DOMException(message, 'AbortError');
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && (error.name === 'AbortError' || error.message === '用户中止'))
  );
}

/** 可中止 sleep；signal 已中止时立即 reject AbortError。 */
export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());

  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = (): void => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(createAbortError());
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelay(policy: RetryPolicy, attemptIndex: number): number {
  return Math.min(policy.baseDelayMs * Math.pow(2, attemptIndex), policy.maxDelayMs);
}

/**
 * 执行一个带重试的异步操作。
 *
 * @param policy 重试策略
 * @param userSignal 用户级信号；中止后不再发起任何 attempt
 * @param attempt 每次尝试；必须使用传入的 signal（attempt 级 controller 已链接 userSignal）
 * @param classify 可重试判定；默认除 AbortError 外都可重试
 */
export async function runWithRetry<T>(
  policy: RetryPolicy,
  userSignal: AbortSignal | undefined,
  attempt: (signal: AbortSignal, attemptIndex: number) => Promise<T>,
  classify: AttemptClassifier = () => ({ retryable: true }),
): Promise<T> {
  const startedAt = Date.now();
  let lastError: unknown;

  for (let attemptIndex = 0; attemptIndex <= policy.maxRetries; attemptIndex++) {
    if (userSignal?.aborted) throw createAbortError();
    if (attemptIndex > 0) {
      const delay = retryDelay(policy, attemptIndex - 1);
      const elapsed = Date.now() - startedAt;
      if (policy.totalBudgetMs > 0 && elapsed + delay > policy.totalBudgetMs) {
        throw lastError instanceof Error ? lastError : new Error('重试总预算耗尽');
      }
      await sleepWithAbort(delay, userSignal);
    }

    const attemptController = new AbortController();
    const onUserAbort = (): void => attemptController.abort();
    if (userSignal?.aborted) throw createAbortError();
    userSignal?.addEventListener('abort', onUserAbort, { once: true });

    try {
      return await attempt(attemptController.signal, attemptIndex);
    } catch (error) {
      lastError = error;
      if (userSignal?.aborted || isAbortError(error)) throw createAbortError();
      const verdict = classify(error);
      if (!verdict.retryable || attemptIndex >= policy.maxRetries) throw error;
    } finally {
      userSignal?.removeEventListener('abort', onUserAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('请求失败');
}
