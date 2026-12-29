// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("sticky user bubble", () => {
  it("sticks the user bubble instead of rendering a separate pinned bar", () => {
    const css = readFileSync("src/app/ui/pages/ConversationsPage.css", "utf8").replace(/\r\n/g, "\n");
    const start = css.indexOf(".conversation-transcript .ant-bubble.conversation-sticky-user-bubble");
    const block = css.slice(start, css.indexOf("}\n", start));
    expect(block).toContain("position: sticky");
    expect(block).toContain("top: 0");
    expect(block).not.toContain("width:");
    expect(css).not.toContain("display: contents");
    expect(css).toContain("conversation-sticky-user-bubble::before");
    expect(css).toContain("z-index: -1");
    expect(css).toContain("background: var(--bg-panel)");
    expect(css).not.toContain("conversation-sticky-user-bubble .ant-bubble-content {");
    expect(css).not.toContain("conversation-pinned-question");
    const page = readFileSync("src/app/ui/pages/ConversationsPage.tsx", "utf8");
    expect(page).not.toContain("conversation-pinned-question");
    expect(page).toContain('message.id === activeTurnNavId');
    expect(page).toContain('root: "conversation-sticky-user-bubble"');
  });

  it("keeps jump-to-turn scrolling aligned with the sticky bubble", () => {
    const page = readFileSync("src/app/ui/pages/ConversationsPage.tsx", "utf8");
    expect(page).toContain('pane.scrollTo({ top: Math.max(0, top), behavior: "smooth" })');
  });
});
