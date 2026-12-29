// @ts-nocheck
import { describe, expect, it } from "vitest";
import { transcriptWindowSize, transcriptWindowStart } from "../../src/app/ui/lib/transcriptWindow.js";

function turns(count: number): Array<{ role: string }> {
  return Array.from({ length: count }, (_, index) => ({ role: index % 2 === 0 ? "user" : "assistant" }));
}

describe("transcript window", () => {
  it("renders the whole transcript when it fits in the window", () => {
    expect(transcriptWindowStart(turns(10), transcriptWindowSize)).toBe(0);
    expect(transcriptWindowStart([], transcriptWindowSize)).toBe(0);
  });

  it("starts at the requested limit when the boundary is a user message", () => {
    // 12 条消息、窗口 5：从下标 7 开始，且 [7] 是助手消息，因此前移到 6（用户消息）。
    expect(transcriptWindowStart(turns(12), 5)).toBe(6);
    // 窗口 4：从下标 8 开始，正好是用户消息，不再前移。
    expect(transcriptWindowStart(turns(12), 4)).toBe(8);
  });

  it("extends the window instead of cutting a turn in half", () => {
    const messages = [{ role: "user" }, { role: "assistant" }, { role: "user" }, { role: "assistant" }];
    // 只留最后一条会只剩回答，必须把对应的提问一起带上。
    expect(transcriptWindowStart(messages, 1)).toBe(2);
    expect(messages[transcriptWindowStart(messages, 1)]?.role).toBe("user");
  });

  it("renders nothing when the limit is not positive", () => {
    expect(transcriptWindowStart(turns(6), 0)).toBe(6);
    expect(transcriptWindowStart(turns(6), -1)).toBe(6);
  });
});
