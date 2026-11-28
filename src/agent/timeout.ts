/** 把毫秒数写成易读的时长：120000 → 2m，10000 → 10s，90000 → 1.5m。 */
export function formatTimeout(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (ms < 60_000) return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  const minutes = ms / 60_000;
  return `${Number.isInteger(minutes) ? minutes : minutes.toFixed(1)}m`;
}

export interface TimeoutHandle {
  readonly signal: AbortSignal;
  /** 操作结束后释放定时器，避免长时间持有进程或测试挂起。 */
  dispose(): void;
}

/**
 * 带明确原因的超时信号。原生 AbortSignal.timeout 的 reason 只有
 * "The operation was aborted due to timeout"，不带时长，轨迹里无法判断卡在哪一步。
 */
export function timeoutAfter(ms: number, label: string): TimeoutHandle {
  const duration = Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.trunc(ms)) : 1;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`${label} timed out after ${formatTimeout(duration)}`));
  }, duration);
  timer.unref?.();
  return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}
