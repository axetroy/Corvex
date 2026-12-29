// @ts-nocheck
import { describe, expect, it } from "vitest";
import { parseSseFrames } from "../../src/app/ui/lib/stream.js";

describe("progress SSE frames", () => {
  it("parses a structured progress snapshot", () => {
    const payload = {
      type: "progress",
      progress: {
        id: "progress-t1", round: 2, toolCalls: 5, outputTokens: 1_200,
        elapsedMs: 12_000, maxRounds: 10, maxToolCalls: 40,
      },
    };
    const { events } = parseSseFrames(`data: ${JSON.stringify(payload)}\n\n`);
    expect(events).toMatchObject([payload]);
  });

  it("parses deadline and checkpoint frames", () => {
    const { events } = parseSseFrames(
      `data: ${JSON.stringify({ type: "deadline", deadline: { id: "wait", limitMs: 180_000, remainingMs: 45_000 } })}\n\n` +
      `data: ${JSON.stringify({ type: "checkpoint", checkpoint: { id: "cp", sha: "a".repeat(40), at: "2026-11-30T00:00:00.000Z" } })}\n\n`,
    );
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "deadline", deadline: { remainingMs: 45_000 } });
    expect(events[1]).toMatchObject({ type: "checkpoint", checkpoint: { id: "cp" } });
  });

  it("parses subagent lifecycle frames", () => {
    const frame = (status: string) => `data: ${JSON.stringify({
      type: "subagent",
      subagent: { id: "run-1", turnId: "turn-1", name: "explorer", status, task: "find auth flow" },
    })}\n\n`;
    const { events } = parseSseFrames(frame("running") + frame("completed"));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "subagent", subagent: { status: "running" } });
    expect(events[1]).toMatchObject({ type: "subagent", subagent: { status: "completed" } });
  });

  it("parses subagent activity steps and cancellation", () => {
    const steps = [
      { id: "tool-1", kind: "tool", text: "read_file ✓", status: "completed", at: 1 },
      { id: "steer-1", kind: "steer", text: "also check tests", status: "completed", at: 2 },
      { id: "bad", kind: "unknown", text: "drop me", at: 3 },
    ];
    const { events } = parseSseFrames(`data: ${JSON.stringify({
      type: "subagent",
      subagent: { id: "run-2", turnId: "turn-2", name: "explore", status: "cancelled", task: "inspect", steps },
    })}\n\n`);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "subagent",
      subagent: { status: "cancelled", steps: [steps[0], steps[1]] },
    });
  });

  it("ignores malformed progress frames", () => {
    const { events } = parseSseFrames(
      `data: ${JSON.stringify({ type: "progress", progress: { id: "p" } })}\n\n`,
    );
    expect(events).toEqual([]);
  });
});
