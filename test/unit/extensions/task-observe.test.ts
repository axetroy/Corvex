// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import type { ConversationProgress, ConversationStreamContext } from "../../../src/model.js";
import { createTaskBudgetState, type TaskBudgetLimits } from "../../../src/agent/task-budget.js";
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
