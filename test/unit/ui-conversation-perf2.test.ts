// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("conversation render performance (round 2)", () => {
  it("isolates each message bubble with CSS containment", () => {
    const css = source("src/app/ui/pages/ConversationsPage.css");
    expect(css).toContain(".conversation-transcript .ant-bubble {");
    expect(css).toContain("contain: layout style paint;");
  });

  it("memoizes the sidebar conversation list items", () => {
    const nav = source("src/app/ui/components/ConversationNavList.tsx");
    expect(nav).toContain("const { items, groupKeys, projectNames } = useMemo(");
    // 列表项不再在每次渲染（含 App 15s 刷新 tick）时重建。
    expect(nav).toContain("}, [conversations, copy]);");
  });
});