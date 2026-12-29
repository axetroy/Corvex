// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  buildContinuationPrompt,
  createContinuationExtension,
  evaluateContinuation,
  type ContinuationState,
} from "../../../src/agent/extensions/continuation/index.js";

const state = (overrides: Partial<ContinuationState> = {}): ContinuationState => ({
  criteria: ["tests pass", "lint clean"],
  rounds: 0,
  maxRounds: 3,
  totalOutputTokens: 100,
  maxOutputTokens: 1_000,
  status: "active",
  ...overrides,
});

describe("continuation evaluation", () => {
  it("continues after an interruption while the goal is unmet", () => {
    expect(evaluateContinuation(state(), { kind: "budget_exhausted" })).toEqual({ shouldContinue: true });
    expect(evaluateContinuation(state(), { kind: "timed_out" })).toEqual({ shouldContinue: true });
    expect(evaluateContinuation(state(), { kind: "validation_failed" })).toEqual({ shouldContinue: true });
  });

  it("stops at the round cap", () => {
    expect(evaluateContinuation(state({ rounds: 3 }), { kind: "validation_failed" })).toEqual({
      shouldContinue: false, stopReason: "max_rounds",
    });
  });

  it("stops at the token cap", () => {
    expect(evaluateContinuation(state({ totalOutputTokens: 1_000 }), { kind: "timed_out" })).toEqual({
      shouldContinue: false, stopReason: "max_tokens",
    });
  });

  it("stops when the goal is met or continuation is disabled", () => {
    expect(evaluateContinuation(state(), { kind: "turn_end", passed: true })).toEqual({
      shouldContinue: false, stopReason: "goal_met",
    });
    expect(evaluateContinuation(state({ criteria: [] }), { kind: "timed_out" })).toEqual({
      shouldContinue: false, stopReason: "disabled",
    });
    expect(evaluateContinuation(state({ status: "stopped" }), { kind: "timed_out" })).toEqual({
      shouldContinue: false, stopReason: "stopped",
    });
  });

  it("builds a bounded continuation prompt", () => {
    const prompt = buildContinuationPrompt({
      criteria: ["tests pass"], round: 2, lastProgress: "x".repeat(3_000),
      trigger: "budget_exhausted", language: "en",
    });
    expect(prompt).toContain('round="2"');
    expect(prompt).toContain("tests pass");
    expect(prompt).toContain("x".repeat(1_500));
    expect(prompt).not.toContain("x".repeat(1_501));
  });

  it("injects the prompt into the system prompt section", () => {
    let handler: ((event: Record<string, unknown>) => void) | undefined;
    const pi = {
      on: (name: string, fn: (event: Record<string, unknown>) => void) => {
        if (name === "before_agent_start") handler = fn;
        return () => { handler = undefined; };
      },
    } as unknown as ExtensionAPI;
    createContinuationExtension({ prompt: "<continuation>continue</continuation>" })(pi);
    const sections: Record<string, string> = {};
    handler?.({ systemPromptOptions: { sections } });
    expect(sections.continuation_context).toBe("<continuation>continue</continuation>");
  });
});
