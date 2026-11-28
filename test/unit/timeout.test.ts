import { describe, expect, it } from "vitest";
import { formatTimeout, timeoutAfter } from "../../src/agent/timeout.js";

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
});
