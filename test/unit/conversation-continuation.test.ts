// @ts-nocheck
import { describe, expect, it } from "vitest";
import { isContinuationRequest } from "../../src/app/conversation-continuation.js";

describe("isContinuationRequest", () => {
  it("matches bare and broad continuation phrases", () => {
    for (const text of [
      "继续", "继续。", "请继续", "接着", "接着做", "继续吧",
      "继续未完成的任务", "继续上次没做完的", "继续刚才那个", "继续之前的任务",
      "continue", "Please continue", "go on", "carry on", "continue where you left off",
    ]) {
      expect(isContinuationRequest(text), text).toBe(true);
    }
  });

  it("does not match requests that name a concrete task", () => {
    for (const text of [
      "继续分析这张图片是什么", "继续改 login.ts 的鉴权", "继续排查 UPDATER 报错",
      "继续未完成的任务，并顺手修 README", "继续跑测试然后把结果发我",
      "please continue with the MR review", "fix the bug",
    ]) {
      expect(isContinuationRequest(text), text).toBe(false);
    }
  });
});
