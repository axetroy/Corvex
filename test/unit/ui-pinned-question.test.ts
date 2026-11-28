import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("pinned question in chat", () => {
  it("sticks the latest user message while the transcript scrolls", () => {
    const page = readFileSync("src/app/ui/pages/ConversationsPage.tsx", "utf8");
    expect(page).toContain("lastUserQuestion");
    expect(page).toContain('className="conversation-pinned-question"');
    expect(page).toContain("setPinnedQuestionVisible(pane.scrollTop > 120)");
    expect(page).toContain("copy.conversationPinnedQuestion");
  });

  it("uses theme variables for the sticky bar", () => {
    const css = readFileSync("src/app/ui/pages/ConversationsPage.css", "utf8");
    const block = css.slice(css.indexOf(".conversation-pinned-question {"), css.indexOf(".conversation-pinned-question-label"));
    expect(block).toContain("position: sticky");
    expect(block).toContain("var(--bg-panel)");
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
