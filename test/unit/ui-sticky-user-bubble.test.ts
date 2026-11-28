import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("sticky user bubble", () => {
  it("sticks the user bubble instead of rendering a separate pinned bar", () => {
    const css = readFileSync("src/app/ui/pages/ConversationsPage.css", "utf8");
    const start = css.indexOf(".conversation-transcript .conversation-sticky-user-bubble .ant-bubble-content");
    const block = css.slice(start, css.indexOf("}\n", start));
    expect(block).toContain("position: sticky");
    expect(block).toContain("top: 0");
    expect(block).toContain("width: fit-content");
    expect(block).toContain("margin-left: auto");
    expect(block).not.toContain("  width: 100%;");
    expect(css).toContain(".conversation-sticky-user-bubble .ant-bubble-body {");
    expect(css).toContain("display: contents");
    expect(css).toContain("conversation-sticky-user-bubble .ant-bubble-content {");
    expect(css).toContain("background: var(--bg-subtle)");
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
