/** 把毫秒数写成易读的时长：120000 → 2m，10000 → 10s，90000 → 1.5m。 */
export function formatTimeout(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (ms < 60_000) return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  const minutes = ms / 60_000;
  return `${Number.isInteger(minutes) ? minutes : minutes.toFixed(1)}m`;
}

/** 带时长与标签的超时错误，让上层能把「超时」与一般失败区分成独立终态。 */
export class TimeoutError extends Error {
  readonly label: string;
  readonly timeoutMs: number;

  constructor(label: string, timeoutMs: number, message?: string) {
    super(message ?? `${label} timed out after ${formatTimeout(timeoutMs)}`);
    this.name = "TimeoutError";
    this.label = label;
    this.timeoutMs = timeoutMs;
  }
}

/** 沿 cause 链识别超时：生成层会把 SDK 错误再包一层。 */
export function isTimeoutError(value: unknown): value is TimeoutError {
  let current: unknown = value;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    if (current instanceof TimeoutError) return true;
    seen.add(current);
    current = current.cause;
  }
  return false;
}

export interface TimeoutHandle {
  readonly signal: AbortSignal;
  /** 有活动时推迟截止点；硬顶计时器不要调用它。 */
  refresh(): void;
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
  let timer: NodeJS.Timeout | undefined;
  let disposed = false;
  const arm = () => {
    timer = setTimeout(() => {
      timer = undefined;
      controller.abort(new TimeoutError(label, duration));
    }, duration);
    timer.unref?.();
  };
  arm();
  return {
    signal: controller.signal,
    refresh: () => {
      // dispose 之后刷新必须无效，否则已结束的请求/会话会被延迟回调「复活」计时器。
      if (disposed || controller.signal.aborted || !timer) return;
      clearTimeout(timer);
      arm();
    },
    dispose: () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
