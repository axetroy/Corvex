// @ts-nocheck
import { describe, expect, it } from "vitest";
import { branchNamePatternSource, isValidBranchName } from "../../src/git/refs.js";

/** 工具 schema 与实际执行共用同一个分支名规则，Unicode 分支必须两处都放行。 */
describe("git branch name validation", () => {
  it("accepts arbitrary Unicode and git-allowed symbols", () => {
    for (const name of [
      "user_用户名称_20261030",
      "修复语言检测",
      "feature/日本語のブランチ",
      "feature/한국어-브랜치",
      "feature/🚀release",
      "feature/★-symbol",
      "feature/a!b$c;d&e(f)+g=h,i@j#k%l'm`n{o",
      "fix/security",
      "main",
    ]) {
      expect(isValidBranchName(name), name).toBe(true);
      expect(new RegExp(branchNamePatternSource).test(name), `schema: ${name}`).toBe(true);
    }
  });

  it("rejects the forms git check-ref-format rejects", () => {
    for (const name of [
      "",
      "-force",
      ".hidden",
      "../escape",
      "fix/a..b",
      "fix//double",
      "/leading",
      "fix/a.lock",
      "foo.lock/bar",
      "foo/.bar",
      "fix/a@{1}",
      "feature/名字 with space",
      "feature/a~b",
      "feature/a:b",
      "feature/a?b",
      "feature/a*b",
      "feature/a[b",
      "feature/a\\b",
      "feature/a\u007f",
      "feature/a\nb",
      "HEAD@{0}",
      "@",
    ]) {
      expect(isValidBranchName(name), name).toBe(false);
      expect(new RegExp(branchNamePatternSource).test(name), `schema: ${name}`).toBe(false);
    }
  });

  it("rejects names Windows cannot store as refs", () => {
    for (const name of [
      'feature/a"b',
      "feature/a<b",
      "feature/a>b",
      "feature/a|b",
      "feature/a./b",
      "feature/con",
      "feature/con.txt",
      "feature/NUL",
      "feature/lpt1",
    ]) {
      expect(isValidBranchName(name), name).toBe(false);
      expect(new RegExp(branchNamePatternSource).test(name), `schema: ${name}`).toBe(false);
    }
  });

  it("honors an explicit shorter max length", () => {
    expect(isValidBranchName("feature/中文分支", 8)).toBe(false);
    expect(isValidBranchName("fix/abc", 8)).toBe(true);
  });

  it("keeps schema and runtime validation aligned at the length boundary", () => {
    const schema = new RegExp(branchNamePatternSource);
    const atLimit = `a/${"b".repeat(198)}`;
    expect(atLimit).toHaveLength(200);
    expect(isValidBranchName(atLimit)).toBe(true);
    expect(schema.test(atLimit)).toBe(true);
    const overLimit = `${atLimit}b`;
    expect(isValidBranchName(overLimit)).toBe(false);
    expect(schema.test(overLimit)).toBe(false);
  });
});
