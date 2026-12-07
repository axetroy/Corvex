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

    // 其它来源仍可用（除非触发全局上限）。
    expect(guard.check("5.6.7.8").allowed).toBe(true);

    now += kbaAttemptDefaults.blockMs + 1;
    expect(guard.check("1.2.3.4").allowed).toBe(true);
    expect(guard.remaining("1.2.3.4")).toBe(5);
  });

  it("applies a global cooldown even when sources rotate", () => {
    let now = 2_000_000;
    const guard = new KbaAttemptGuard(undefined, () => now);
    for (let i = 0; i < kbaAttemptDefaults.globalMaxAttempts; i += 1) {
      guard.recordFailure(`10.0.0.${i}`);
    }
    const blocked = guard.check("192.168.1.50");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    now += kbaAttemptDefaults.globalBlockMs + 1;
    expect(guard.check("192.168.1.50").allowed).toBe(true);
  });

  it("clears only the successful source", () => {
    const guard = new KbaAttemptGuard();
    for (let i = 0; i < 3; i += 1) guard.recordFailure("a");
    guard.recordFailure("b");
    guard.recordSuccess("a");
    expect(guard.remaining("a")).toBe(5);
    expect(guard.remaining("b")).toBe(4);
  });
});
