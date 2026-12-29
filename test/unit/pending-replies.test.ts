// @ts-nocheck
import { describe, expect, it } from "vitest";
import { expiredPendingReplies, pendingReplyTimeoutMs, type PendingReply } from "../../src/app/ui/lib/pendingReplies.js";

function pending(since: number): PendingReply {
  return { turnId: "turn-1", since, message: "hello" };
}

describe("pending conversation replies", () => {
  it("keeps entries that are still inside the timeout", () => {
    const entries = new Map([["a", pending(1_000)]]);
    expect(expiredPendingReplies(entries, 1_000 + pendingReplyTimeoutMs - 1)).toEqual([]);
  });

  it("releases entries at and after the timeout", () => {
    const entries = new Map([["a", pending(1_000)]]);
    expect(expiredPendingReplies(entries, 1_000 + pendingReplyTimeoutMs)).toEqual(["a"]);
    expect(expiredPendingReplies(entries, 1_000 + pendingReplyTimeoutMs + 60_000)).toEqual(["a"]);
  });

  it("only lists the conversations that timed out, in insertion order", () => {
    const entries = new Map<string, PendingReply>([
      ["old", pending(0)],
      ["fresh", pending(100_000)],
      ["older", pending(-5_000)],
    ]);
    expect(expiredPendingReplies(entries, 100_000, 90_000)).toEqual(["old", "older"]);
  });

  it("accepts a custom timeout and an empty set", () => {
    const entries = new Map([["a", pending(0)]]);
    expect(expiredPendingReplies(entries, 10, 10)).toEqual(["a"]);
    expect(expiredPendingReplies(entries, 9, 10)).toEqual([]);
    expect(expiredPendingReplies(new Map(), 10)).toEqual([]);
  });

  it("waits long enough that a slow first token does not trip it", () => {
    expect(pendingReplyTimeoutMs).toBeGreaterThanOrEqual(60_000);
  });
});
