// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("feedback UI", () => {
  it("renders a global robot button and binds the current conversation when present", () => {
    const widget = source("src/app/ui/components/FeedbackWidget.tsx");
    expect(widget).toContain("TbRobot");
    expect(widget).toContain("feedback-widget-button");
    expect(widget).toContain('aria-expanded={open}');
    expect(widget).toContain("fetchJson<ConversationDetail>");
    expect(widget).toContain('? `/api/ops/conversations/${encodeURIComponent(conversationId)}/feedback`');
    expect(widget).toContain(': "/api/ops/feedback"');
    expect(widget).toContain("feedbackContextTurn");
    expect(widget).toContain("feedbackNoContext");
    expect(widget).toContain("copy.feedbackDescriptionUnbound");
    expect(widget).toContain("feedback-widget-count");
    expect(widget).toContain("feedbackRoundTemplate");
    expect(widget).toContain("ref={inputRef}");
    expect(widget).toContain("inputRef.current?.focus()");
  });

  it("auto-closes shortly after a successful submission", () => {
    const widget = source("src/app/ui/components/FeedbackWidget.tsx");
    expect(widget).toContain("setTimeout(() => {");
    expect(widget).toContain("}, 1200);");
    expect(widget).toContain("cancelAnimationFrame");
  });

  it("keeps IDs and long titles on one line", () => {
    const widget = source("src/app/ui/components/FeedbackWidget.tsx");
    expect(widget).toContain('className="feedback-widget-id"');
    const css = source("src/app/ui/components/FeedbackWidget.css");
    expect(css).toContain("overflow-x: hidden");
    expect(css).toContain(".feedback-widget-id {");
    expect(css).toContain("white-space: nowrap");
  });

  it("animates the panel open and respects reduced motion", () => {
    const css = source("src/app/ui/components/FeedbackWidget.css");
    expect(css).toContain(".feedback-widget-panel.is-open");
    expect(css).toContain("transition: opacity 180ms ease");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("does not block page clicks when the panel is closed", () => {
    const css = source("src/app/ui/components/FeedbackWidget.css");
    expect(css).toContain("pointer-events: none");
    expect(css).toContain(".feedback-widget-panel.is-open {");
    expect(css).toContain("pointer-events: auto");
    expect(css).toContain("position: absolute;");
  });

  it("mounts the widget on both the console shell and the admin console", () => {
    const app = source("src/app/ui/App.tsx");
    expect(app).toContain('import { FeedbackWidget } from "./components/FeedbackWidget.js";');
    expect(app).toContain("<FeedbackWidget copy={copy} />");
    expect(app).toContain("<FeedbackWidget copy={copy} conversationId={routeId || undefined} />");
  });

  it("no longer keeps the report in the conversation context menu", () => {
    const nav = source("src/app/ui/components/ConversationNavList.tsx");
    expect(nav).not.toContain('key: "feedback"');
    expect(nav).not.toContain("sendJson");
  });

  it("lists, handles and exports feedback from the admin page", () => {
    const page = source("src/app/ui/pages/AdminFeedbackPage.tsx");
    expect(page).toContain("/api/ops/admin/feedback?");
    expect(page).toContain('"PATCH"');
    expect(page).toContain("downloadFile(");
    expect(page).toContain("<Table<ConversationFeedback>");
    expect(page).toContain("<Pagination");
    expect(page).toContain("<Panel title={copy.adminFeedbackListTitle}>");
    expect(page).toContain("admin-feedback-toolbar");
    expect(page).toContain("formatRelativeTime(");
    expect(page).toContain("FiFileText");
    expect(page).toContain("aria-label={copy.adminFeedbackIssue}");
    expect(page).toContain("adminFeedbackTotalTemplate");
    expect(page).toContain('defaultFilter: FeedbackFilter = "unresolved"');
    expect(page).toContain("adminFeedbackStatusUnresolved");
  });

  it("downloads JSON through a temporary anchor and releases the object URL", () => {
    const helper = source("src/app/ui/lib/download.ts");
    expect(helper).toContain("URL.createObjectURL(blob)");
    expect(helper).toContain("URL.revokeObjectURL(url)");
    expect(helper).toContain("handleUnauthorized(response");
    expect(helper).toContain('accept = "application/json"');
  });

  it("uses only theme variables for new feedback styles", () => {
    const css = source("src/app/ui/components/FeedbackWidget.css");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain("var(--bg-panel)");
    expect(css).toContain("var(--primary)");
  });
});
