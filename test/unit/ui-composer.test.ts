// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("chat composer footer", () => {
  it("exposes a visible add-to-queue action", () => {
    const page = source("src/app/ui/pages/ConversationsPage.tsx");
    expect(page).toContain('className="conversation-queue-button"');
    expect(page).toContain("title={`${copy.queueHint} ${copy.queueShortcutHint}`}");
    expect(page).toContain('submitMessage(queued, "queue")');
    expect(page).toContain("⌘/Ctrl ↵");
  });

  it("submits on plain Enter now that the built-in send button is gone", () => {
    const page = source("src/app/ui/pages/ConversationsPage.tsx");
    expect(page).toContain('event.key === "Enter" && !event.shiftKey && !event.altKey');
    expect(page).toContain('void submitMessage(message);');
  });

  it("maps Cmd/Ctrl+Enter to queue and blocks the default send", () => {
    const page = source("src/app/ui/pages/ConversationsPage.tsx");
    expect(page).toContain('event.key === "Enter" && (event.metaKey || event.ctrlKey)');
    expect(page).toContain("!event.nativeEvent.isComposing");
    expect(page).toContain('void submitMessage(queued, "queue")');
  });

  it("keeps the attachment entry compact but accessible", () => {
    const page = source("src/app/ui/pages/ConversationsPage.tsx");
    expect(page).toContain('aria-label={copy.attachFile}');
    expect(page).toContain('<span aria-hidden="true">+</span>');
  });


  it("keeps all actions in one footer row and sends interjections by default", () => {
    const page = source("src/app/ui/pages/ConversationsPage.tsx");
    expect(page).toContain("suffix={false}");
    expect(page).toContain('className="conversation-send-button"');
    expect(page).toContain("if (message) void submitMessage(message);");
    expect(page).not.toContain("label: copy.interrupt");
    expect(page).not.toContain('submitMessage(draftMessage, "interrupt")');
    expect(page).not.toContain("copy.moreActions");
  });

  it("uses theme variables for new footer styles", () => {
    const css = source("src/app/ui/pages/ConversationsPage.css");
    const block = css.slice(css.indexOf(".conversation-queue-button"), css.indexOf(".conversation-context-brief"));
    expect(block).toContain("var(--border-soft)");
    expect(block).toContain("var(--text-secondary)");
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
