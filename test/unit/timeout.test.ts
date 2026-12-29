// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { formatTimeout, isTimeoutError, timeoutAfter, TimeoutError } from "../../src/agent/timeout.js";

describe("timeout helpers", () => {
  it("formats durations in readable units", () => {
    expect(formatTimeout(500)).toBe("500ms");
    expect(formatTimeout(10_000)).toBe("10s");
    expect(formatTimeout(90_000)).toBe("1.5m");
    expect(formatTimeout(120_000)).toBe("2m");
    expect(formatTimeout(1_800_000)).toBe("30m");
  });

  it("aborts with a reason that includes the duration", async () => {
    const handle = timeoutAfter(10, "web request");
    await new Promise<void>((resolve) => {
      const fallback = setTimeout(resolve, 1000);
      handle.signal.addEventListener("abort", () => {
        clearTimeout(fallback);
        resolve();
      }, { once: true });
    });
    expect(String(handle.signal.reason)).toContain("web request timed out after 10ms");
    handle.dispose();
  });

  it("refreshes the deadline so ongoing activity does not time out", () => {
    // 用假定时器避免依赖真实时钟：CI 卡顿不应影响「刷新后未超时」的判定。
    vi.useFakeTimers();
    try {
      const handle = timeoutAfter(40, "session");
      vi.advanceTimersByTime(25);
      handle.refresh();
      vi.advanceTimersByTime(25);
      expect(handle.signal.aborted).toBe(false);
      vi.advanceTimersByTime(25);
      expect(handle.signal.aborted).toBe(true);
      handle.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays disposed even if refresh is called later", () => {
    vi.useFakeTimers();
    try {
      const handle = timeoutAfter(40, "model request");
      let aborted = false;
      handle.signal.addEventListener("abort", () => { aborted = true; });
      handle.dispose();
      handle.refresh();
      vi.advanceTimersByTime(200);
      expect(aborted).toBe(false);
      expect(handle.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("identifies a timeout error through the cause chain", () => {
    const timeout = new TimeoutError("agent session", 30_000);
    expect(timeout.label).toBe("agent session");
    expect(timeout.timeoutMs).toBe(30_000);
    expect(isTimeoutError(timeout)).toBe(true);
    expect(isTimeoutError(new Error("wrapped", { cause: timeout }))).toBe(true);
    expect(isTimeoutError(new Error("unrelated"))).toBe(false);
  });
});
