import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("feedback UI", () => {
  it("exposes a bug report action in the conversation list with a CSP-safe modal", () => {
    const nav = source("src/app/ui/components/ConversationNavList.tsx");
    expect(nav).toContain('key: "feedback"');
    expect(nav).toContain("Modal.useModal()");
    expect(nav).toContain("modalContextHolder");
    expect(nav).toContain("/feedback`, { content }, copy, \"POST\"");
    expect(nav).toContain("conversation-feedback-input");
  });

  it("wires an admin feedback page into the console navigation", () => {
    const consoleSource = source("src/app/ui/pages/AdminConsole.tsx");
    expect(consoleSource).toContain('route === "admin/feedback"');
    expect(consoleSource).toContain('adminPath("feedback")');
    expect(consoleSource).toContain("<AdminFeedbackPage");
  });

  it("lists, handles and exports feedback from the admin page", () => {
    const page = source("src/app/ui/pages/AdminFeedbackPage.tsx");
    expect(page).toContain("/api/ops/admin/feedback?");
    expect(page).toContain('"PATCH"');
    expect(page).toContain("downloadJson(");
    expect(page).toContain("<Table<ConversationFeedback>");
    expect(page).toContain("<Pagination");
  });

  it("downloads JSON through a temporary anchor and releases the object URL", () => {
    const helper = source("src/app/ui/lib/download.ts");
    expect(helper).toContain("URL.createObjectURL(blob)");
    expect(helper).toContain("URL.revokeObjectURL(url)");
    expect(helper).toContain("handleUnauthorized(response");
  });

  it("uses only theme variables for new feedback styles", () => {
    const css = source("src/app/ui/pages/AdminFeedbackPage.css");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain("var(--text-secondary)");
    expect(css).toContain("var(--border-soft)");
  });
});
