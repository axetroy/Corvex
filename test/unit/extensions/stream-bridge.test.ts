// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  createStreamBridgeExtension,
  type StreamBridgeOptions,
} from "../../../src/agent/extensions/stream-bridge/index.js";

type Handler = (event: Record<string, unknown>) => void;

function harness(options: StreamBridgeOptions) {
  const handlers = new Map<string, Handler>();
  const pi = {
    on: (name: string, handler: Handler) => {
      handlers.set(name, handler);
      return () => { handlers.delete(name); };
    },
  } as unknown as ExtensionAPI;
  createStreamBridgeExtension(options)(pi);
  return (name: string, event: Record<string, unknown>) => handlers.get(name)?.(event);
}

const assistant = (parts: AssistantMessage["content"]): AssistantMessage =>
  ({ role: "assistant", content: parts }) as AssistantMessage;

describe("stream bridge extension", () => {
  it("resets text and thinking streams on each assistant message", () => {
    const text: Array<{ reset: boolean; text: string }> = [];
    const thinking: Array<{ reset: boolean; text: string }> = [];
    const emit = harness({
      onText: (update) => text.push(update),
      onThinking: (update) => thinking.push(update),
    });
    emit("message_start", { message: assistant([]) });
    expect(text).toEqual([{ reset: true, text: "" }]);
    expect(thinking).toEqual([{ reset: true, text: "" }]);
  });

  it("streams thinking before text within one update", () => {
    const order: string[] = [];
    const emit = harness({
      onText: () => order.push("text"),
      onThinking: () => order.push("thinking"),
    });
    emit("message_update", {
      message: assistant([
        { type: "text", text: "answer" },
        { type: "thinking", thinking: "reasoning" },
      ]),
    });
    expect(order).toEqual(["thinking", "text"]);
  });

  it("emits final thinking with a duration on message_end", () => {
    const updates: Array<{ text: string; durationMs?: number }> = [];
    const emit = harness({ onThinking: (update) => updates.push(update) });
    emit("message_start", { message: assistant([]) });
    emit("message_update", { message: assistant([{ type: "thinking", thinking: "reasoning" }]) });
    emit("message_end", { message: assistant([]) });
    const final = updates.at(-1);
    expect(final?.text).toBe("reasoning");
    expect(final?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("bridges tool calls and extracts schedule cards", () => {
    const tools: Array<{ id: string; status: string; output?: string }> = [];
    const cards: unknown[] = [];
    const emit = harness({
      onTool: (tool) => tools.push(tool),
      onScheduleCard: (card) => cards.push(card),
    });
    emit("tool_execution_start", { toolCallId: "t1", toolName: "run", args: { a: 1 } });
    emit("tool_execution_end", {
      toolCallId: "t1", toolName: "run", isError: false, durationMs: 12,
      result: { content: [{ type: "text", text: "ok" }], details: { type: "scheduled_task_card" } },
    });
    expect(tools[0]).toMatchObject({ id: "t1", status: "running" });
    expect(tools[1]).toMatchObject({ id: "t1", status: "succeeded", output: "ok" });
    expect(cards).toEqual([]); // 非法 card 被逐字段校验拒绝
  });
});
