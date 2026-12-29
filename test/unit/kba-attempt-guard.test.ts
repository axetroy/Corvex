// @ts-nocheck
import { describe, expect, it } from "vitest";
import { KbaAttemptGuard, kbaAttemptDefaults } from "../../src/app/kba-attempt-guard.js";

describe("knowledge authentication brute-force guard", () => {
  it("allows attempts until the per-source limit, then blocks with a cooldown", () => {
    let now = 1_000_000;
    const guard = new KbaAttemptGuard(undefined, () => now);
    expect(guard.remaining("1.2.3.4")).toBe(5);
    for (let i = 0; i < 4; i += 1) guard.recordFailure("1.2.3.4");
    expect(guard.remaining("1.2.3.4")).toBe(1);
    expect(guard.check("1.2.3.4").allowed).toBe(true);

    guard.recordFailure("1.2.3.4");
    const blocked = guard.check("1.2.3.4");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(guard.level("1.2.3.4")).toBe(1);

    now += kbaAttemptDefaults.baseBlockMs + 1;
    expect(guard.check("1.2.3.4").allowed).toBe(true);
    expect(guard.remaining("1.2.3.4")).toBe(5);
  });

  it("uses exponential backoff for a repeatedly blocked source", () => {
    let now = 3_000_000;
    const guard = new KbaAttemptGuard(undefined, () => now);
    const lock = () => {
      for (let i = 0; i < 5; i += 1) guard.recordFailure("8.8.8.8");
    };
    lock();
    expect(guard.level("8.8.8.8")).toBe(1);
    const firstBlock = guard.check("8.8.8.8").retryAfterSeconds!;

    now += kbaAttemptDefaults.baseBlockMs + 1;
    expect(guard.check("8.8.8.8").allowed).toBe(true);
    lock();
    expect(guard.level("8.8.8.8")).toBe(2);
    const secondBlock = guard.check("8.8.8.8").retryAfterSeconds!;
    expect(secondBlock).toBeGreaterThan(firstBlock);
    expect(secondBlock).toBeLessThanOrEqual(kbaAttemptDefaults.maxBlockMs / 1000);
  });

  it("tightens budgets during high-rate mode without blocking innocent sources", () => {
    let now = 2_000_000;
    const guard = new KbaAttemptGuard(undefined, () => now);
    for (let i = 0; i < kbaAttemptDefaults.globalMaxAttempts; i += 1) {
      guard.recordFailure(`10.0.0.${i}`);
    }
    expect(guard.highRateActive()).toBe(true);
    // 不再一刀切拒绝：新来源仍可提交，只是失败额度收紧到 2。
    expect(guard.check("192.168.1.50").allowed).toBe(true);
    expect(guard.remaining("192.168.1.50")).toBe(2);

    now += kbaAttemptDefaults.highRateDurationMs + 1;
    expect(guard.highRateActive()).toBe(false);
    expect(guard.remaining("192.168.1.50")).toBe(5);
  });

  it("clears only the successful source", () => {
    const guard = new KbaAttemptGuard();
    for (let i = 0; i < 3; i += 1) guard.recordFailure("a");
    guard.recordFailure("b");
    guard.recordSuccess("a");
    expect(guard.remaining("a")).toBe(5);
    expect(guard.remaining("b")).toBe(4);
  });

  it("decays the backoff level after long inactivity", () => {
    let now = 4_000_000;
    const guard = new KbaAttemptGuard(undefined, () => now);
    for (let i = 0; i < 5; i += 1) guard.recordFailure("x");
    expect(guard.level("x")).toBe(1);
    now += kbaAttemptDefaults.baseBlockMs + kbaAttemptDefaults.windowMs + 1;
    expect(guard.check("x").allowed).toBe(true);
    expect(guard.level("x")).toBe(0);
  });
});
