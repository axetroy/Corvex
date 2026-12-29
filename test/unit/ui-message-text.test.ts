// @ts-nocheck
import { describe, expect, it } from "vitest";
import { normalizeAssistantText } from "../../src/app/ui/lib/message-text.js";

describe("assistant text normalization", () => {
  it("strips the followups block from streamed text", () => {
    const streamed = '\n\nDone.\n<corvex_followups>["run tests","check diff"]</corvex_followups>\n\n\n';
    expect(normalizeAssistantText(streamed)).toBe("Done.");
    expect(normalizeAssistantText("Done.")).toBe(normalizeAssistantText(streamed));
  });

  it("keeps ordinary text and collapses excessive trailing blank lines", () => {
    expect(normalizeAssistantText("  hello\nworld\n\n\n\n")).toBe("hello\nworld");
  });
});
