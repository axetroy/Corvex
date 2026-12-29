// @ts-nocheck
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
    expect(nav).toContain("if (offset === 0) return page.items;");
  });

  it("refreshes the first page even after loading more pages", () => {
    // 翻页后 offset 已被改大；轮询仍必须请求第一页，否则最新会话永远不会更新。
    expect(nav).toContain("const paging = lastFetchedOffsetRef.current !== offset;");
    expect(nav).toContain("const requestOffset = paging ? offset : 0;");
    expect(nav).toContain("offset=${requestOffset}");
    // 刷新时把新到的第一页放到最前，其余已加载会话保持原顺序并去重。
    expect(nav).toContain("const fresh = new Set(page.items.map((item) => item.id));");
    expect(nav).toContain("return [...page.items, ...current.filter((item) => !fresh.has(item.id))];");
    // 翻页请求不能用第一页的 ETag，否则会拿到 304 而丢掉这一页。
    expect(nav).toContain("paging ? null : listEtagRef.current");
  });

  it("ignores load-more clicks while the previous page is still in flight", () => {
    // 连点会让在途请求被取消，offset 已跳过一页，中间那页就永远补不回来。
    expect(nav).toContain("if (lastFetchedOffsetRef.current !== offset) return;");
  });

  it("removes a deleted conversation locally and returns to the first page", () => {
    // 删除后必须本地移除，并且 offset 归零；否则已翻页的列表会一直留着这一行。
    expect(nav).toContain("setConversations((current) => current.filter((entry) => entry.id !== item.id));");
    expect(nav).toContain("setTotal((current) => Math.max(0, current - 1));");
    expect(nav).toContain("setOffset(0);");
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
