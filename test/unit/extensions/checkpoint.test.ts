// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { createIncrementalCheckpointExtension } from "../../../src/agent/extensions/checkpoint/index.js";

type Handler = (event: Record<string, unknown>) => void;

function harness(intervalTools = 2) {
  const handlers = new Map<string, Handler>();
  const trigger = vi.fn();
  const pi = {
    on: (name: string, fn: Handler) => {
      handlers.set(name, fn);
      return () => { handlers.delete(name); };
    },
  } as unknown as ExtensionAPI;
  createIncrementalCheckpointExtension({ intervalTools, onCheckpoint: trigger })(pi);
  return { emit: (name: string, event: Record<string, unknown> = {}) => handlers.get(name)?.(event), trigger };
}

describe("incremental checkpoint extension", () => {
  it("requests a checkpoint every N tool calls", () => {
    const h = harness(2);
    h.emit("tool_execution_end");
    expect(h.trigger).not.toHaveBeenCalled();
    h.emit("tool_execution_end");
    expect(h.trigger).toHaveBeenCalledTimes(1);
    h.emit("tool_execution_end");
    h.emit("tool_execution_end");
    expect(h.trigger).toHaveBeenCalledTimes(2);
  });

  it("flushes on the final assistant message", () => {
    const h = harness(5);
    h.emit("tool_execution_end");
    h.emit("message_end", { message: { role: "assistant" } });
    expect(h.trigger).toHaveBeenCalledTimes(1);
  });

  it("does not checkpoint on an unfinished tool round", () => {
    const h = harness(5);
    h.emit("message_end", { message: { role: "assistant" } });
    expect(h.trigger).not.toHaveBeenCalled();
  });
});
