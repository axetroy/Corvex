import { describe, expect, it } from "vitest";
import { TimeoutError } from "../../../src/agent/timeout.js";
import {
  abortableDelay,
  buildLlmRetryNotice,
  isRetryableModelError,
  resolveLlmRetryConfig,
  resolveLlmRetryDecision,
} from "../../../src/agent/extensions/llm-retry/index.js";

describe("llm retry policy", () => {
  const config = resolveLlmRetryConfig({ maxAttempts: 3, baseDelayMs: 1_000, maxDelayMs: 30_000 });

  it("classifies transient errors as retryable", () => {
    expect(isRetryableModelError(new TimeoutError("model request", 1_000))).toBe(true);
    expect(isRetryableModelError(new Error("429 Too Many Requests: rate limit exceeded"))).toBe(true);
    expect(isRetryableModelError(new Error("provider overloaded, try again"))).toBe(true);
    expect(isRetryableModelError(new Error("fetch failed: ECONNRESET"))).toBe(true);
    const withStatus = Object.assign(new Error("upstream error"), { status: 503 });
    expect(isRetryableModelError(withStatus)).toBe(true);
  });

  it("does not retry non-transient errors", () => {
    expect(isRetryableModelError(new Error("context length exceeded"))).toBe(false);
    expect(isRetryableModelError(new Error("invalid api key"))).toBe(false);
    expect(isRetryableModelError(new Error("400 bad request: invalid_request"))).toBe(false);
    expect(isRetryableModelError(new Error("budget_exhausted"))).toBe(false);
  });

  it("respects attempt budget and computes capped exponential backoff", () => {
    expect(resolveLlmRetryDecision(new Error("rate limited"), 3, config).retry).toBe(false);
    const first = resolveLlmRetryDecision(new Error("rate limited"), 0, config);
    expect(first.retry).toBe(true);
    expect(first.reason).toBe("rate limited");
    expect(first.delayMs).toBeGreaterThanOrEqual(1_000);
    const later = resolveLlmRetryDecision(new Error("timeout"), 2, config);
    expect(later.retry).toBe(true);
    expect(later.delayMs).toBeLessThanOrEqual(30_000);
  });

  it("honors a server Retry-After, capped to maxDelayMs", () => {
    const withHeader = Object.assign(new Error("rate limited"), { headers: { "retry-after": "2" } });
    const decision = resolveLlmRetryDecision(withHeader, 0, config);
    expect(decision.delayMs).toBe(2_000);
    const huge = Object.assign(new Error("rate limited"), { retryAfter: 999 });
    expect(resolveLlmRetryDecision(huge, 0, config).delayMs).toBe(30_000);
  });

  it("disables retries when maxAttempts is 0", () => {
    const disabled = resolveLlmRetryConfig({ maxAttempts: 0 });
    expect(resolveLlmRetryDecision(new Error("rate limited"), 0, disabled).retry).toBe(false);
  });

  it("builds a bilingual retry notice", () => {
    expect(buildLlmRetryNotice("zh-CN", "rate limited (429)", 1, 3, 2_000))
      .toBe("正在重试（第 1/3 次）：rate limited (429)，2 秒后重试。");
    expect(buildLlmRetryNotice("en", "request timed out", 2, 3, 4_000))
      .toBe("Retrying (attempt 2/3): request timed out; retrying in 4s.");
  });

  it("abortableDelay returns false when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await abortableDelay(10, controller.signal)).toBe(false);
    expect(await abortableDelay(0)).toBe(true);
  });
});