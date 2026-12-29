// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  buildGoalValidationRequest,
  createGoalValidationExtension,
  parseValidationCommands,
  parseGoalValidation,
  type GoalValidationResult,
} from "../../../src/agent/extensions/goal-validation/index.js";

describe("goal validation", () => {
  it("parses PASS and FAIL from the first line", () => {
    expect(parseGoalValidation("PASS: tests pass and diff matches", "en")).toMatchObject({
      passed: true,
      reason: "tests pass and diff matches",
    });
    expect(parseGoalValidation("FAIL\n- test X did not run", "zh-CN")).toMatchObject({
      passed: false,
      reason: "- test X did not run",
    });
  });

  it("fails closed when the validator output is unrecognizable", () => {
    const result = parseGoalValidation("I think it is probably done", "en");
    expect(result.passed).toBe(false);
    expect(result.reason).toContain("I think");
  });

  it("builds a request that carries criteria, evidence and diff but bounds them", () => {
    const request = buildGoalValidationRequest({
      criteria: ["tests pass", "file exists"],
      answer: "done",
      evidence: "git_diff: succeeded",
      diff: "+line",
      diffTruncated: true,
      language: "en",
    });
    expect(request).toContain("tests pass");
    expect(request).toContain("git_diff: succeeded");
    expect(request).toContain("+line");
    expect(request).toContain("diff truncated");
    expect(request.length).toBeLessThan(40_000);
  });

  it("parses executable checks from acceptance criteria", () => {
    expect(parseValidationCommands([
      "tests pass || run: npm test",
      "lint clean || run: pnpm lint",
      "plain criterion",
    ])).toEqual([
      { criterion: "tests pass", command: "npm test" },
      { criterion: "lint clean", command: "pnpm lint" },
    ]);
  });

  it("renders real executed checks ahead of self-reports", () => {
    const request = buildGoalValidationRequest({
      criteria: ["tests pass || run: npm test"],
      answer: "tests pass",
      evidence: "git_diff: succeeded",
      diff: "",
      diffTruncated: false,
      language: "en",
      checks: [{
        criterion: "tests pass", command: "npm test", exitCode: 1,
        output: "FAIL test/a.test.ts", truncated: false,
      }],
    });
    expect(request).toContain("Executed black-box checks");
    expect(request).toContain("exitCode=1");
    expect(request).toContain("FAIL test/a.test.ts");
  });
});

describe("goal validation extension", () => {
  it("parses the validator's final answer and reports it", () => {
    let handler: ((event: Record<string, unknown>) => void) | undefined;
    const results: GoalValidationResult[] = [];
    const pi = {
      on: (name: string, fn: (event: Record<string, unknown>) => void) => {
        if (name === "message_end") handler = fn;
        return () => { handler = undefined; };
      },
    } as unknown as ExtensionAPI;
    createGoalValidationExtension({
      language: "en",
      onResult: (result) => results.push(result),
    })(pi);

    handler?.({
      message: {
        role: "assistant",
        content: [{ type: "text", text: "PASS\nall criteria met" }],
      } as AssistantMessage,
    });
    expect(results).toEqual([{ passed: true, reason: "all criteria met" }]);
  });

  it("ignores non-assistant messages", () => {
    let handler: ((event: Record<string, unknown>) => void) | undefined;
    const pi = {
      on: (name: string, fn: (event: Record<string, unknown>) => void) => {
        if (name === "message_end") handler = fn;
        return () => { handler = undefined; };
      },
    } as unknown as ExtensionAPI;
    createGoalValidationExtension({ language: "en", onResult: () => {} })(pi);
    handler?.({ message: { role: "user", content: [] } });
  });
});
