// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contextSegmentKey, mergeContextNotice, replaceToolCall, updateLastSegment } from "../../src/app/ui/lib/conversationTimelineMerge.js";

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

  it("keys context notices by id", () => {
    expect(contextSegmentKey("context.compact")).toBe("context-context.compact");
  });

  it("keeps one entry with a repeat count for updates from the same source", () => {
    const segments: Segment[] = [{ kind: "thinking", key: "thinking-0", text: "..." }];
    mergeContextNotice(segments, "context.compact", "first", make);
    mergeContextNotice(segments, "context.compact", "second", make);
    mergeContextNotice(segments, "context.compact", "third", make);
    expect(segments).toHaveLength(2);
    expect(segments[1]).toMatchObject({ key: "context-context.compact", text: "third", count: 3 });
  });

  it("keeps unrelated context notices separate", () => {
    const segments: Segment[] = [];
    mergeContextNotice(segments, "context.compact", "compacted", make);
    mergeContextNotice(segments, "context.trim", "trimmed", make);
    expect(segments.map((segment) => segment.key)).toEqual(["context-context.compact", "context-context.trim"]);
  });

  it("replaces (not mutates) the updated segment so memoized rows re-render", () => {
    const first = { kind: "thinking", key: "thinking-0", text: "partial", durationMs: 100 };
    const segments: Array<{ kind: string; key: string; text: string; durationMs?: number }> = [first];
    updateLastSegment(segments, "thinking", "partial + more", 200);
    expect(segments[0]).toMatchObject({ key: "thinking-0", text: "partial + more", durationMs: 200 });
    // 关键：必须是新对象，memo 的浅比较才会发现变化并刷新已展开的面板。
    expect(segments[0]).not.toBe(first);
    expect(first.text).toBe("partial");
  });

  it("leaves other segments untouched when updating streaming text", () => {
    const thinking = { kind: "thinking", key: "thinking-0", text: "thinking..." };
    const tool = { kind: "tool", key: "tool-1", text: "" };
    const segments = [thinking, tool];
    updateLastSegment(segments, "thinking", "thinking... done");
    expect(segments[0]).not.toBe(thinking);
    expect(segments[1]).toBe(tool);
  });

  it("replaces context notice objects as well (memo-safe)", () => {
    const segments: Segment[] = [];
    mergeContextNotice(segments, "context.compact", "first", make);
    const original = segments[0]!;
    mergeContextNotice(segments, "context.compact", "second", make);
    expect(segments[0]).not.toBe(original);
    expect(original.text).toBe("first");
    expect(segments[0]).toMatchObject({ text: "second", count: 2 });
  });

  it("replaces tool call entries instead of mutating them in place", () => {
    const original = { kind: "tool", key: "tool-1", id: "call-1", call: { name: "read_file" } };
    const segments = [original];
    expect(replaceToolCall(segments, "call-1", { name: "write_file" })).toBe(true);
    expect(segments[0]).not.toBe(original);
    expect(segments[0]!.call).toEqual({ name: "write_file" });
    expect(original.call).toEqual({ name: "read_file" });
    expect(replaceToolCall(segments, "missing", {})).toBe(false);
    expect(segments).toHaveLength(1);
  });
});
