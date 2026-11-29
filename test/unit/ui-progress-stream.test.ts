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

  it("ignores malformed progress frames", () => {
    const { events } = parseSseFrames(
      `data: ${JSON.stringify({ type: "progress", progress: { id: "p" } })}\n\n`,
    );
    expect(events).toEqual([]);
  });
});
