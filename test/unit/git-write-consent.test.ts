// @ts-nocheck
import { describe, expect, it } from "vitest";
import { hasExplicitGitWriteConsent } from "../../src/app/git-write-consent.js";

describe("git write consent", () => {
  it("requires an explicit commit/push/publish request", () => {
    for (const text of [
      "提交这些改动", "把改动推送到 feature 分支", "发布到 GitLab", "请 commit",
      "push 到远端", "publish this branch", "create a MR for these changes",
    ]) {
      expect(hasExplicitGitWriteConsent(text), text).toBe(true);
    }
  });

  it("does not treat local work requests or postponed writes as consent", () => {
    for (const text of [
      "修复这个 bug", "继续", "先别提交，我要再看看", "不要 push",
      "暂时不发布", "do not commit", "don't push yet", "改完再说", "",
      "解释一下 git commit 和 push 的区别", "what is a git commit?",
    ]) {
      expect(hasExplicitGitWriteConsent(text), text).toBe(false);
    }
  });
});
