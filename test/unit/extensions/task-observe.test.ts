import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import type { ConversationProgress, ConversationStreamContext } from "../../../src/model.js";
import { createTaskBudgetState, type TaskBudgetLimits } from "../../../src/agent/task-budget.js";
import { createToolLoopState } from "../../../src/agent/tool-loop.js";
import {
  createTaskObserveExtension,
  type TaskObserveOptions,
} from "../../../src/agent/extensions/task-observe/index.js";

type Handler = (event: Record<string, unknown>) => void;

function harness(overrides: Partial<TaskObserveOptions> = {}) {
  const handlers = new Map<string, Handler>();
  const notices: ConversationStreamContext[] = [];
  const steers: string[] = [];
  const progress: ConversationProgress[] = [];
  const exhausted: Array<{ reason: string; value: number }> = [];
  const taskBudget = createTaskBudgetState();
  const options: TaskObserveOptions = {
    taskBudget,
    limits: {},
    toolLoop: createToolLoopState(),
    language: "en",
    startedAt: Date.now() - 5_000,
    onNotice: (item) => notices.push(item),
    onSteer: (text) => steers.push(text),
    onProgress: (item) => progress.push(item),
    onExhausted: (reason, value) => exhausted.push({ reason, value }),
    ...overrides,
  };
  const pi = {
    on: (name: string, handler: Handler) => {
      handlers.set(name, handler);
      return () => { handlers.delete(name); };
    },
  } as unknown as ExtensionAPI;
  createTaskObserveExtension(options)(pi);
  return {
    emit: (name: string, event: Record<string, unknown>) => handlers.get(name)?.(event),
    notices, steers, progress, exhausted, taskBudget,
  };
}

const assistantEnd = (output: number) => ({
  message: { role: "assistant", usage: { output } },
});

describe("task observe extension", () => {
  it("emits a soft wrap-up notice and a progress snapshot at the round ceiling", () => {
    const limits: TaskBudgetLimits = { maxRounds: 1 };
    const h = harness({ limits });
    h.emit("message_end", assistantEnd(10));
    expect(h.steers[0]).toContain("budget");
    expect(h.notices.some((item) => item.id.startsWith("task-budget-"))).toBe(true);
    expect(h.progress[0]).toMatchObject({ round: 1, outputTokens: 10 });
    expect(h.progress[0]!.elapsedMs).toBeGreaterThanOrEqual(5_000);
    expect(h.exhausted).toEqual([]);
  });

  it("reports a hard token ceiling through onExhausted only once", () => {
    const h = harness({ limits: { hardMaxOutputTokens: 100 } });
    h.emit("message_end", assistantEnd(120));
    h.emit("message_end", assistantEnd(120));
    expect(h.exhausted).toEqual([{ reason: "tokens", value: 120 }]);
    expect(h.progress).toEqual([]);
  });

  it("detects repeated tool calls and stops at the hard loop threshold", () => {
    const h = harness({ limits: { hardMaxToolCalls: 20 } });
    for (let i = 0; i < 6; i += 1) {
      h.emit("tool_execution_start", { toolCallId: `t${i}`, args: { path: "a" } });
      h.emit("tool_execution_end", {
        toolCallId: `t${i}`, toolName: "read_file", isError: false, result: { content: [] },
      });
    }
    expect(h.notices.some((item) => item.id.startsWith("tool-loop-"))).toBe(true);
    expect(h.exhausted).toEqual([{ reason: "tool_calls", value: 6 }]);
  });

  it("steers a bounded tool-output warning instead of aborting", () => {
    const h = harness({ toolResultByteLimit: 10, toolBudgetWarningRatio: 0.5 });
    h.emit("tool_execution_end", {
      toolCallId: "t1", toolName: "run", isError: false,
      result: { content: [{ type: "text", text: "1234567890" }] },
    });
    expect(h.steers[0]).toContain("tool-output budget");
    expect(h.exhausted).toEqual([]);
  });
});
