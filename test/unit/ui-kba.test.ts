// @ts-nocheck
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { en, zhCN } from "../../src/app/ui/lib/i18n.js";
import {
  kbaQuestionSignature,
  kbaResetOnSignatureChange,
} from "../../src/app/ui/lib/kbaGateState.js";
import { AdminKbaPage } from "../../src/app/ui/pages/AdminKbaPage.js";
import { KbaGate } from "../../src/app/ui/pages/KbaGate.js";

const questions = [
  { id: "a", question: "城市？", hint: "沿海" },
  { id: "b", question: "口号？", hint: "四字" },
  { id: "c", question: "宠物？", hint: "猫" },
];

/** 真实渲染答题页：问题、提示、输入框与两个操作都在，而不是检查源码里有没有字符串。 */
function renderGate(): string {
  return renderToStaticMarkup(createElement(KbaGate, {
    copy: en,
    questions,
    challenge: "signed.challenge",
    onVerified: () => {},
    onRefreshQuestions: async () => {},
  }));
}

describe("knowledge authentication UI", () => {
  it("shows every drawn question with its hint and both actions before OAuth", () => {
    const markup = renderGate();
    for (const item of questions) {
      expect(markup).toContain(item.question);
      expect(markup).toContain(item.hint);
    }
    expect(markup).toContain(en.kbaSubmit);
    expect(markup).toContain(en.kbaRefreshQuestions);
    expect(markup).toContain(en.kbaHintLabel);
    // 答案输入框初始为空。
    expect(markup).toContain(`placeholder="${en.kbaAnswerPlaceholder}"`);
  });

  it("clears answers and errors when the drawn questions or challenge change", () => {
    const first = kbaQuestionSignature(questions, "challenge-1");
    // 同一组题：保留用户输入，不被重渲染清掉。
    expect(kbaResetOnSignatureChange(first, first, questions.length)).toBeUndefined();

    // 换一组题（题 id 或 challenge 任一变化）：旧答案必须清空，否则按 index 留着必然答错。
    const next = kbaQuestionSignature(
      [{ id: "d" }, { id: "e" }, { id: "f" }],
      "challenge-2",
    );
    expect(next).not.toBe(first);
    expect(kbaResetOnSignatureChange(next, first, 3)).toEqual({
      signature: next,
      answers: ["", "", ""],
      error: "",
    });
    expect(kbaQuestionSignature(questions, "challenge-2")).not.toBe(first);
    // 题数变化时答案数组长度跟随新题数。
    expect(kbaResetOnSignatureChange(next, first, 4)?.answers).toEqual(["", "", "", ""]);
  });

  it("renders the admin bank editor with add/remove controls", () => {
    const markup = renderToStaticMarkup(createElement(AdminKbaPage, { copy: en }));
    expect(markup).toContain(en.kbaAdminTitle);
    expect(markup).toContain(en.kbaAdminAdd);
    expect(markup).toContain(en.kbaAdminRemove);
    expect(markup).toContain(en.kbaAdminAnswerPlaceholder);
    expect(markup).toContain(en.kbaAdminSave);
  });

  it("ships matching copy in both languages", () => {
    for (const copy of [en, zhCN]) {
      expect(copy.kbaHintLabel).toBeTruthy();
      expect(copy.kbaAdminTitle).toBeTruthy();
      expect(copy.kbaAdminHintPlaceholder).toBeTruthy();
      expect(copy.kbaLocked).toBeTruthy();
      expect(copy.kbaRefreshQuestions).toBeTruthy();
    }
  });
});
