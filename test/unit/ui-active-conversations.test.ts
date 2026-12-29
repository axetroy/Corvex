// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("active conversations admin UI", () => {
  it("polls the admin endpoint and shows both restart states", () => {
    const page = source("src/app/ui/pages/AdminActiveConversationsPage.tsx");
    expect(page).toContain('"/api/ops/admin/active-conversations"');
    expect(page).toContain("setInterval");
    expect(page).toContain("copy.adminActiveSafe");
    expect(page).toContain("copy.adminActiveBusy");
    expect(page).toContain("copy.statuses[value]");
    expect(page).toContain("conversationsPath(value)");
  });

  it("is reachable from the admin console operations menu", () => {
    const consoleSource = source("src/app/ui/pages/AdminConsole.tsx");
    expect(consoleSource).toContain('route === "admin/active-conversations"');
    expect(consoleSource).toContain('adminPath("active-conversations")');
    expect(consoleSource).toContain("<AdminActiveConversationsPage");
  });

  it("ships matching copy in both languages", () => {
    for (const path of ["src/app/ui/lib/i18n.en.ts", "src/app/ui/lib/i18n.zh.ts"]) {
      const copy = source(path);
      expect(copy).toContain("adminActiveTitle:");
      expect(copy).toContain("adminActiveSafe:");
      expect(copy).toContain("adminActiveBusy:");
      expect(copy).toContain("adminActiveColumnStatus:");
    }
  });
});
