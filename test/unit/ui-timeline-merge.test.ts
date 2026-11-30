import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contextSegmentKey, mergeContextNotice } from "../../src/app/ui/lib/conversationTimelineMerge.js";

interface Segment { kind: string; key: string; text: string; count?: number }
const make = (key: string, text: string): Segment => ({ kind: "context", key, text });

describe("conversation notice merging", () => {
  it("shows the streaming cursor only on the final answer and the spinner only for running tools", () => {
    const timeline = readFileSync(
      new URL("../../src/app/ui/components/ConversationTimeline.tsx", import.meta.url),
      "utf8",
    );
    const css = readFileSync(
      new URL("../../src/app/ui/pages/ConversationsPage.css", import.meta.url),
      "utf8",
    );
    expect(timeline).toContain('item.segment.key === "final-answer"');
    expect(timeline).toContain("active && hasRunningTool");
    expect(css).toContain(".conversation-assistant-text.is-final .x-markdown > :last-child::after");
    expect(css).not.toContain(".is-streaming .x-markdown > :last-child::after {");
  });

  it("counts thinking as a process step and hides a zero-step label", () => {
    const source = readFileSync(
      new URL("../../src/app/ui/components/ConversationTimeline.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toContain('if (segment.kind === "thinking") {');
    expect(source).toContain("String(summary.steps)");
    expect(source).toContain("{summary.steps > 0 ? (");
    expect(source).not.toContain("String(summary.tools)");
  });

  it("shares one segment for all microcompact notices", () => {
    expect(contextSegmentKey("microcompact-a,b")).toBe("microcompact");
    expect(contextSegmentKey("context.compact")).toBe("context-context.compact");
  });

  it("keeps one entry with a repeat count instead of flooding the timeline", () => {
    const segments: Segment[] = [{ kind: "thinking", key: "thinking-0", text: "..." }];
    mergeContextNotice(segments, "microcompact-a", "first", make);
    mergeContextNotice(segments, "microcompact-b", "second", make);
    mergeContextNotice(segments, "microcompact-c", "third", make);
    expect(segments).toHaveLength(2);
    expect(segments[1]).toMatchObject({ key: "microcompact", text: "third", count: 3 });
  });

  it("keeps unrelated context notices separate", () => {
    const segments: Segment[] = [];
    mergeContextNotice(segments, "context.compact", "compacted", make);
    mergeContextNotice(segments, "context.trim", "trimmed", make);
    expect(segments.map((segment) => segment.key)).toEqual(["context-context.compact", "context-context.trim"]);
  });
});
