// @ts-nocheck
import { describe, expect, it } from "vitest";
import {
  BudgetExhaustedError,
  checkToolCallBudget,
  createTaskBudgetState,
  isBudgetExhaustedError,
  observeTaskBudget,
  wrapUpNotice,
} from "../../src/agent/task-budget.js";
import { ModelBudgetExceededError } from "../../src/store.js";

describe("task budget", () => {
  it("wraps up at the round ceiling and only once", () => {
    const state = createTaskBudgetState();
    const limits = { maxRounds: 3 };
    expect(observeTaskBudget(state, limits, 100).wrapUp).toBe(false);
    expect(observeTaskBudget(state, limits, 100).wrapUp).toBe(false);
    expect(observeTaskBudget(state, limits, 100).wrapUp).toBe(true);
    expect(observeTaskBudget(state, limits, 100).wrapUp).toBe(false);
  });

  it("wraps up at the output token ceiling", () => {
    const state = createTaskBudgetState();
    const limits = { maxOutputTokens: 1_000 };
    expect(observeTaskBudget(state, limits, 600).wrapUp).toBe(false);
    expect(observeTaskBudget(state, limits, 500).wrapUp).toBe(true);
    expect(state.outputTokens).toBe(1_100);
  });

  it("exhausts hard round and token limits without a soft prompt", () => {
    const rounds = createTaskBudgetState();
    expect(observeTaskBudget(rounds, { hardMaxRounds: 2 }, 10).exhausted).toBeUndefined();
    expect(observeTaskBudget(rounds, { hardMaxRounds: 2 }, 10).exhausted).toEqual({ reason: "rounds", value: 2 });

    const tokens = createTaskBudgetState();
    expect(observeTaskBudget(tokens, { hardMaxOutputTokens: 1_000 }, 600).exhausted).toBeUndefined();
    expect(observeTaskBudget(tokens, { hardMaxOutputTokens: 1_000 }, 500).exhausted).toEqual({
      reason: "tokens", value: 1_100,
    });
  });

  it("exhausts the hard tool-call limit", () => {
    const state = createTaskBudgetState();
    state.toolCalls = 5;
    expect(checkToolCallBudget(state, { hardMaxToolCalls: 5 }).exhausted).toEqual({
      reason: "tool_calls", value: 5,
    });
    expect(checkToolCallBudget(state, { hardMaxToolCalls: 6 }).exhausted).toBeUndefined();
  });

  it("disabled when limits are zero", () => {
    const state = createTaskBudgetState();
    for (let i = 0; i < 20; i += 1) {
      expect(observeTaskBudget(state, { maxRounds: 0, maxOutputTokens: 0 }, 999).wrapUp).toBe(false);
    }
    expect(checkToolCallBudget(state, { hardMaxToolCalls: 0 }).exhausted).toBeUndefined();
  });

  it("identifies a localized budget error through the cause chain", () => {
    const error = new BudgetExhaustedError("rounds", 5, "zh-CN");
    expect(error.message).toContain("硬上限");
    expect(isBudgetExhaustedError(error)).toBe(true);
    expect(isBudgetExhaustedError(new Error("wrapped", { cause: error }))).toBe(true);
    expect(isBudgetExhaustedError(new Error("unrelated"))).toBe(false);
  });

  it("recognizes a daily model budget error as exhausted through the cause chain", () => {
    const error = new ModelBudgetExceededError(1_000);
    expect(isBudgetExhaustedError(error)).toBe(true);
    expect(isBudgetExhaustedError(new Error("wrapped", { cause: error }))).toBe(true);
  });

  it("localizes the notice", () => {
    expect(wrapUpNotice("zh-CN", "rounds", 5)).toContain("最终汇报");
    expect(wrapUpNotice("en", "tokens", 100)).toContain("final report");
  });
});
