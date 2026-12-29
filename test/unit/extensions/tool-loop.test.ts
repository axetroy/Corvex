// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import type { ConversationStreamContext } from "../../../src/model.js";
import {
  createToolLoopExtension,
  createToolLoopState,
  recordToolCall,
  toolSignature,
} from "../../../src/agent/extensions/tool-loop/index.js";

describe("tool loop detection", () => {
  it("builds stable argument signatures regardless of key order", () => {
    expect(toolSignature("read_file", { path: "a", startLine: 1 }))
      .toBe(toolSignature("read_file", { startLine: 1, path: "a" }));
    expect(toolSignature("read_file", { path: "a" })).not.toBe(toolSignature("read_file", { path: "b" }));
  });

  it("detects consecutive identical calls and notifies once", () => {
    const state = createToolLoopState();
    const notices = [];
    for (let i = 0; i < 10; i += 1) {
      const notice = recordToolCall(state, "read_file", { path: "a" }, false);
      if (notice) notices.push(notice);
    }
    expect(notices).toHaveLength(2);
    expect(notices[0]).toMatchObject({ reason: "consecutive", count: 4, hard: false });
    expect(notices[1]).toMatchObject({ reason: "consecutive", count: 6, hard: true });
  });

  it("resets consecutive count when a different call intervenes", () => {
    const state = createToolLoopState();
    for (let i = 0; i < 3; i += 1) recordToolCall(state, "read_file", { path: "a" }, false);
    recordToolCall(state, "read_file", { path: "b" }, false);
    expect(recordToolCall(state, "read_file", { path: "a" }, false)).toBeUndefined();
  });

  it("detects repeated calls even when interleaved", () => {
    const state = createToolLoopState();
    const notices = [];
    for (let i = 0; i < 8; i += 1) {
      recordToolCall(state, "search_text", { query: "x" }, false);
      const notice = recordToolCall(state, "read_file", { path: "y" }, false);
      if (notice) notices.push(notice);
    }
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ reason: "repeated", count: 8 });
  });

  it("detects consecutive failures by tool name", () => {
    const state = createToolLoopState();
    const notices = [];
    for (let i = 0; i < 3; i += 1) {
      const notice = recordToolCall(state, "git_push", { sha: `sha-${i}` }, true);
      if (notice) notices.push(notice);
    }
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ reason: "failures", count: 3, hard: false });
  });

  it("hard-stops repeated failures even with different arguments", () => {
    const state = createToolLoopState();
    const notices = [];
    for (let i = 0; i < 5; i += 1) {
      const notice = recordToolCall(state, "git_push", { sha: `sha-${i}` }, true);
      if (notice) notices.push(notice);
    }
    expect(notices).toHaveLength(2);
    expect(notices[1]).toMatchObject({ reason: "failures", count: 5, hard: true });
  });
});

describe("tool loop extension", () => {
  it("owns its state and wires start/end events into notice and hard stop", () => {
    const handlers = new Map<string, (event: Record<string, unknown>) => void>();
    const notices: ConversationStreamContext[] = [];
    const exhausted: Array<{ reason: string; value: number }> = [];
    const pi = {
      on: (name: string, handler: (event: Record<string, unknown>) => void) => {
        handlers.set(name, handler);
        return () => { handlers.delete(name); };
      },
    } as unknown as ExtensionAPI;
    createToolLoopExtension({
      language: "en",
      onNotice: (item) => notices.push(item),
      onExhausted: (reason, value) => exhausted.push({ reason, value }),
    })(pi);

    for (let i = 0; i < 6; i += 1) {
      handlers.get("tool_execution_start")?.({ toolCallId: `t${i}`, args: { path: "a" } });
      handlers.get("tool_execution_end")?.({
        toolCallId: `t${i}`, toolName: "read_file", isError: false, result: { content: [] },
      });
    }

    expect(notices.some((item) => item.id.startsWith("tool-loop-"))).toBe(true);
    expect(notices[0]?.text).toContain("read_file");
    expect(exhausted).toEqual([{ reason: "tool_calls", value: 6 }]);
  });
});
