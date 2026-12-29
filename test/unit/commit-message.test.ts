// @ts-nocheck
import { describe, expect, it } from "vitest";
import { conversationCommitPrefix } from "../../src/git/commit-message.js";
import {
  buildCommitMessagePrompt, getCommitMessageSystemPrompt, maxCommitDiffChars, normalizeCommitMessage,
} from "../../src/agent/commit-message.js";

describe("generated publish commit messages", () => {
  it("builds a bounded prompt carrying intent and changes", () => {
    for (const language of ["en", "zh-CN"] as const) {
      expect(getCommitMessageSystemPrompt(language)).toContain("Conventional Commit");
    }
    const prompt = buildCommitMessagePrompt({
      request: "fix login",
      changes: "--- src/a.ts (M)\n+ const a = 1;",
      truncated: true,
    });
    expect(prompt).toContain("fix login");
    expect(prompt).toContain("+ const a = 1;");
    expect(prompt).toContain("truncated");
    const long = buildCommitMessagePrompt({
      request: "", changes: "x".repeat(maxCommitDiffChars * 2), truncated: false,
    });
    expect(long.length).toBeLessThan(maxCommitDiffChars + 400);
  });

  it("normalizes model output and rejects placeholders", () => {
    expect(normalizeCommitMessage("```\nfix(auth): 修正登录\n```")).toBe("fix(auth): 修正登录");
    expect(normalizeCommitMessage('"feat: add search"')).toBe("feat: add search");
    expect(normalizeCommitMessage(`${conversationCommitPrefix}abc`)).toBeUndefined();
    expect(normalizeCommitMessage("   ")).toBeUndefined();
    expect(normalizeCommitMessage("feat: x\n\nbody line")).toBe("feat: x\n\nbody line");
  });
});
