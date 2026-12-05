import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("sidebar conversation list rendering", () => {
  const nav = source("src/app/ui/components/ConversationNavList.tsx");

  it("isolates the list rows in a memoized component", () => {
    // 外壳每 15s 的刷新 tick 不应重建全部行（每行含 Dropdown）。
    expect(nav).toContain("const ConversationList = memo(function ConversationList(");
    expect(nav).toContain("<ConversationList");
  });

  it("passes stable callbacks and grouping props", () => {
    // 内联 groupable / onActiveChange 会让分组与所有行重新渲染。
    expect(nav).toContain("groupable={groupable}");
    expect(nav).toContain("onActiveChange={onActiveChange}");
    expect(nav).toContain("const handleActiveChange = useCallback(");
    expect(nav).toContain("const handleExpandChange = useCallback(");
    expect(nav).toContain("const expandedGroups = useMemo(");
    expect(nav).not.toContain("onActiveChange={(key) =>");
    expect(nav).not.toContain("groupable={{");
  });

  it("isolates row painting so long lists skip offscreen rows", () => {
    const css = source("src/app/ui/components/ConversationNavList.css");
    expect(css).toContain("content-visibility: auto;");
    // 行高固定，40px 的占位与实际高度一致，不会造成滚动条跳动。
    expect(css).toContain("contain-intrinsic-size: auto 40px;");
    expect(css).toContain("contain: layout style paint;");
  });

  it("relies on the server ordering instead of re-sorting or deep comparison", () => {
    // 服务端已按 updated_at DESC 排序；304 也已挡住未变化的轮询。
    expect(nav).not.toContain("JSON.stringify(item) === JSON.stringify");
    expect(nav).not.toContain(".sort((a, b) => Date.parse(b.updatedAt)");
    expect(nav).toContain("setConversations(page.items);");
  });

  it("caps the mounted rows and reveals loaded ones on demand", () => {
    expect(nav).toContain("const { mounted, hidden } = loadedRowWindow(items.length, mountedRows);");
    expect(nav).toContain("setMountedRows((current) => current + conversationRowLimit)");
    expect(nav).toContain("items={visibleItems}");
    expect(nav).toContain("copy.conversationShowMoreRows");
    // 没有超过上限时保持 items 引用，memo 列表不会因为新数组重渲染。
    expect(nav).toContain("mounted >= items.length ? items : items.slice(0, mounted)");
  });

  it("stops polling while the sidebar is collapsed", () => {
    // 收起只是 display: none，不能继续每 15s 拉取并渲染。
    expect(nav).toContain("collapsed?: boolean;");
    expect(nav).toContain("if (collapsed) return;");
    expect(nav).toContain("showArchived, collapsed]);");
    expect(source("src/app/ui/App.tsx")).toContain("collapsed={navigationCollapsed}");
  });

  it("reads the selected conversation through a ref inside cached rows", () => {
    // 列表项 JSX 被缓存后，删除确认必须读 ref 才不会用切换前的会话 id。
    expect(nav).toContain("const conversationIdRef = useRef(conversationId);");
    expect(nav).toContain("if (conversationIdRef.current === item.id)");
  });
});
