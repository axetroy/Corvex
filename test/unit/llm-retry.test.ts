// @ts-nocheck
import { describe, expect, it } from "vitest";
import {
  buildLlmRetryNotice, resolveSdkRetrySettings, summarizeRetryReason,
} from "../../src/agent/llm-retry.js";

describe("SDK retry settings", () => {
  it("maps Corvex settings to the SDK retry configuration", () => {
    expect(resolveSdkRetrySettings({
      maxAttempts: 3, baseDelayMs: 1_000, maxDelayMs: 30_000,
    })).toEqual({
      enabled: true, maxRetries: 3, baseDelayMs: 1_000, maxAgentDelayMs: 30_000,
    });
    expect(resolveSdkRetrySettings({ maxAttempts: 0 }).enabled).toBe(false);
    expect(resolveSdkRetrySettings({ maxAttempts: 99 }).maxRetries).toBe(10);
    expect(resolveSdkRetrySettings({ baseDelayMs: -1 }).baseDelayMs).toBe(0);
  });

  it("summarizes SDK error text without leaking the full message", () => {
    expect(summarizeRetryReason("429 Too Many Requests: rate limit exceeded")).toBe("rate limited");
    expect(summarizeRetryReason("provider overloaded (529)")).toBe("provider overloaded");
    expect(summarizeRetryReason("gateway timeout")).toBe("gateway timeout");
    expect(summarizeRetryReason("ECONNRESET while reading body")).toBe("connection reset");
  });

  it("builds a bilingual retry notice from SDK event fields", () => {
    expect(buildLlmRetryNotice("zh-CN", "rate limited (429)", 1, 3, 2_000))
      .toBe("正在重试（第 1/3 次）：rate limited，2 秒后重试。");
    expect(buildLlmRetryNotice("en", "request timed out", 2, 3, 4_000))
      .toBe("Retrying (attempt 2/3): request timed out; retrying in 4s.");
  });
});
