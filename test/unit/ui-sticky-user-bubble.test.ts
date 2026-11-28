import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("sticky user bubble", () => {
  it("sticks the user bubble instead of rendering a separate pinned bar", () => {
    const css = readFileSync("src/app/ui/pages/ConversationsPage.css", "utf8");
    const block = css.slice(css.indexOf(".conversation-transcript .ant-bubble.ant-bubble-end"), css.indexOf(".conversation-turn-nav {"));
    expect(block).toContain("position: sticky");
    expect(block).toContain("top: 8px");
    expect(css).not.toContain("conversation-pinned-question");
    const page = readFileSync("src/app/ui/pages/ConversationsPage.tsx", "utf8");
    expect(page).not.toContain("conversation-pinned-question");
  });

  it("keeps jump-to-turn scrolling aligned with the sticky bubble", () => {
    const page = readFileSync("src/app/ui/pages/ConversationsPage.tsx", "utf8");
    expect(page).toContain('pane.scrollTo({ top: Math.max(0, top), behavior: "smooth" })');
  });
});
