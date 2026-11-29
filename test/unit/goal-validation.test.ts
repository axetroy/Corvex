import { describe, expect, it } from "vitest";
import { buildGoalValidationRequest, parseGoalValidation } from "../../src/agent/goal-validation.js";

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
});
