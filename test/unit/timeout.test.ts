import { describe, expect, it } from "vitest";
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

  it("refreshes the deadline so ongoing activity does not time out", async () => {
    const handle = timeoutAfter(40, "session");
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      handle.refresh();
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      expect(handle.signal.aborted).toBe(false);
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      expect(handle.signal.aborted).toBe(true);
    } finally {
      handle.dispose();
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
