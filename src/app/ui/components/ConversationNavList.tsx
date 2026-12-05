import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Dropdown, Modal, Typography } from "antd";
import { Conversations } from "@ant-design/x";
import type { ConversationItemType } from "@ant-design/x";
import { fetchJsonIfNoneMatch, handleUnauthorized } from "../lib/api.js";
import { ArchiveIcon } from "./icons.js";
import { errorMessage } from "../../../errors.js";
import { conversationRowLimit, loadedRowWindow } from "../lib/listWindow.js";
import type { Copy, Locale } from "../lib/i18n.js";
import type { ConversationPage, ConversationSummary } from "../lib/types.js";
import { Empty, ErrorBanner } from "./common.js";
import "./ConversationNavList.css";

/** 列表每页条数与分组收起状态的存储键。 */
const conversationPageSize = 50;
const collapsedGroupsKey = "corvex-ops-conversation-collapsed-groups";
const conversationGroupColors = ["#4f8ef7", "#27a37a", "#b977e0", "#e0923a", "#e46a6a", "#38a8b8"];

function readCollapsedGroups(): Set<string> {
  try {
    const saved = window.localStorage.getItem(collapsedGroupsKey);
    if (saved) return new Set(JSON.parse(saved) as string[]);
  } catch (error) {
    window.console.warn("read conversation group preference failed", error);
  }
  return new Set();
}

function saveCollapsedGroups(collapsed: Set<string>): void {
  try {
    window.localStorage.setItem(collapsedGroupsKey, JSON.stringify([...collapsed]));
  } catch (error) {
    window.console.warn("save conversation group preference failed", error);
  }
}

/** 按仓库 ID 取稳定分组色，让相邻仓库在视觉上立刻能区分。 */
function conversationGroupColor(key: string): string {
  let hash = 0;
  for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return conversationGroupColors[hash % conversationGroupColors.length]!;
}

interface Props {
  conversationId: string;
  copy: Copy;
  locale: Locale;
  refreshToken: number;
  /** 侧栏是否收起；收起时列表不可见，不再轮询。 */
  collapsed?: boolean;
  onConversationChange: (conversationId: string) => void;
  onRefresh: () => void;
}

interface ConversationListProps {
  items: ConversationItemType[];
  projectNames: Map<string, string>;
  activeKey: string | undefined;
  expandedGroups: string[];
  onActiveChange: (key: string) => void;
  onExpandChange: (keys: string[]) => void;
}

/**
 * 纯展示的会话列表：只在条目、选中项、展开状态变化时重渲染。
 *
 * 外壳每 15s 的刷新 tick 会带着新 props 重渲染父组件，而列表每行都包含一个
 * Dropdown 与若干 rc 组件；把这一层拆成 memo，避免空闲时重建全部行。
 */
const ConversationList = memo(function ConversationList({
  items, projectNames, activeKey, expandedGroups, onActiveChange, onExpandChange,
}: ConversationListProps) {
  // groupable 保持稳定引用：否则 Conversations 每次渲染都会重新分组。
  const groupable = useMemo(() => ({
    label: (group: string) => {
      const projectName = projectNames.get(String(group)) ?? String(group);
      return (
        <span className="conversation-group-label" title={projectName}>
          <span
            className="conversation-group-dot"
            style={{ backgroundColor: conversationGroupColor(String(group)) }}
            aria-hidden="true"
          />
          <span className="conversation-group-name">{projectName}</span>
        </span>
      );
    },
    collapsible: true,
    expandedKeys: expandedGroups,
    onExpand: onExpandChange,
  }), [projectNames, expandedGroups, onExpandChange]);

  return (
    <Conversations
      items={items}
      activeKey={activeKey}
      onActiveChange={onActiveChange}
      groupable={groupable}
    />
  );
});

/**
 * 左侧导航里的会话列表：会话是侧栏的主对象，选中即切换路由。
 * 列表数据、归档与删除都在这里自持，右侧工作区只负责当前会话的内容。
 */
export function ConversationNavList({ conversationId, copy, refreshToken, collapsed = false, onConversationChange, onRefresh }: Props) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState(readCollapsedGroups);
  const [error, setError] = useState("");
  /** 已加载但尚未挂载的行数上限：翻很多页后不必让每行都参与布局与绘制。 */
  const [mountedRows, setMountedRows] = useState(conversationRowLimit);
  // 切换归档视图等于换了一份列表，重新从头挂载。
  useEffect(() => {
    setMountedRows(conversationRowLimit);
  }, [showArchived]);
  const [modal, modalContextHolder] = Modal.useModal();
  /** 加载更多时记住视口顶部的会话，新页到达后滚回同一条，避免列表跳动。 */
  const listRef = useRef<HTMLDivElement>(null);
  const scrollAnchorRef = useRef<string | null>(null);
  // 列表项 JSX 被缓存，删除确认里读 ref 才能拿到当前选中的会话，而不是缓存时的值。
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;

  /** 列表 ETag：只对轮询的第一页有效，翻页或切换归档时必须重新取整份。 */
  const listEtagRef = useRef<string | null>(null);
  useEffect(() => {
    listEtagRef.current = null;
  }, [offset, showArchived, copy]);

  /** 上一次请求的 offset：变化说明用户刚换页（加载更多 / 切换归档），这次必须按它取页。 */
  const lastFetchedOffsetRef = useRef<number | null>(null);

  useEffect(() => {
    // 侧栏收起时只是 display: none，组件仍挂载；这里直接跳过轮询，
    // 展开会让 effect 重新运行，立即补一次最新列表。
    if (collapsed) return;
    let active = true;
    // 换页（加载更多 / 切换归档 / 删除后回到第一页）按当前 offset 取页；
    // 其余情况（15s 轮询、发送后刷新）固定刷新第一页。
    // 否则翻过页之后 offset 指向更早的一页，最新会话永远不会更新。
    const paging = lastFetchedOffsetRef.current !== offset;
    const requestOffset = paging ? offset : 0;
    fetchJsonIfNoneMatch<ConversationPage>(
      `/api/ops/conversations?limit=${conversationPageSize}&offset=${requestOffset}&archived=${showArchived}`,
      copy,
      paging ? null : listEtagRef.current,
    )
      .then((result) => {
        // 304：列表没有变化，直接保留现有状态，连比较带重渲染一起省掉。
        if (!active || result.notModified) return;
        // 只有请求真正落地才记住 offset：被打断的翻页会在下一次刷新时重试。
        lastFetchedOffsetRef.current = offset;
        if (requestOffset === 0) listEtagRef.current = result.etag;
        const page = result.value;
        if (paging) {
          // 换页：回到第一页就整份替换（丢弃已经翻过的页），加载更多则并入尾部。
          if (requestOffset === 0) {
            setConversations(page.items);
            setTotal((current) => (current === page.total ? current : page.total));
            return;
          }
          setConversations((current) => {
            const byId = new Map(current.map((item) => [item.id, item]));
            for (const item of page.items) byId.set(item.id, item);
            return [...byId.values()];
          });
          setTotal(page.total);
          return;
        }
        // 刷新：把新到的第一页放到最前，其余已加载的会话保持原顺序并去重；
        // 只加载了一页时直接替换，这样别处删掉的会话也会消失。
        setConversations((current) => {
          if (offset === 0) return page.items;
          const fresh = new Set(page.items.map((item) => item.id));
          return [...page.items, ...current.filter((item) => !fresh.has(item.id))];
        });
        setTotal((current) => (current === page.total ? current : page.total));
      })
      .catch((cause: unknown) => active && setError(errorMessage(cause)));
    return () => { active = false; };
  }, [copy, offset, refreshToken, showArchived, collapsed]);

  // 新页合并后把锚点会话滚回顶部，让「加载更多」不改变用户正在看的位置。
  useEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    scrollAnchorRef.current = null;
    const frame = requestAnimationFrame(() => {
      const list = listRef.current?.querySelector<HTMLElement>(".ant-conversations");
      const item = list?.querySelector<HTMLElement>(`[data-conversation-id="${CSS.escape(anchor)}"]`);
      if (list && item) list.scrollTop += item.getBoundingClientRect().top - list.getBoundingClientRect().top;
    });
    return () => cancelAnimationFrame(frame);
  }, [conversations]);

  // 列表项（含 Dropdown/JSX）只在数据或 copy 变化时重建；App 每 15s 的刷新 tick
  // 会让 NavList 重渲染，缓存避免每次都重建全部会话项。
  // 顺序直接用服务端结果（`ORDER BY updated_at DESC, id DESC`），不再复制排序。
  const { items, groupKeys, projectNames } = useMemo(() => {
    const projectNames = new Map<string, string>();
    const items: ConversationItemType[] = conversations.map((item) => {
      const group = `${item.projectId}`;
      projectNames.set(group, item.projectName);
      const running = item.lastTurnStatus === "queued" || item.lastTurnStatus === "running";
      return {
        key: item.id,
        group,
        label: (
          <Dropdown
            trigger={["contextMenu"]}
            menu={{
              items: [
                { key: "archive", label: item.archived ? copy.conversationMenuUnarchive : copy.conversationMenuArchive },
                { key: "delete", label: copy.conversationMenuDelete, danger: true },
              ],
              onClick: ({ key }) => {
                if (key === "archive") void changeArchived(item, !item.archived);
                else confirmDelete(item);
              },
            }}
          >
            <div
              className={`conversation-summary-label${item.archived ? " is-archived" : ""}`}
              data-conversation-id={item.id}
              title={item.title || item.projectName}
            >
              <Typography.Text ellipsis>{item.title || item.projectName}</Typography.Text>
              {running ? <span className="conversation-summary-active" aria-label={copy.statuses.running} /> : null}
            </div>
          </Dropdown>
        ),
      };
    });
    return { items, groupKeys: [...new Set(items.map((item) => item.group!))], projectNames };
  }, [conversations, copy]);
  const { mounted, hidden } = loadedRowWindow(items.length, mountedRows);
  // 未超过上限时直接复用 items 引用，memo 的列表组件才不会因新数组而重渲染。
  const visibleItems = useMemo(
    () => (mounted >= items.length ? items : items.slice(0, mounted)),
    [items, mounted],
  );
  // 展开的分组与两个回调都保持稳定引用，memo 的列表才不会随父组件重渲染。
  const expandedGroups = useMemo(
    () => groupKeys.filter((group) => !collapsedGroups.has(group)),
    [groupKeys, collapsedGroups],
  );
  const handleActiveChange = useCallback((key: string) => {
    if (key) onConversationChange(key);
  }, [onConversationChange]);
  const handleExpandChange = useCallback((keys: string[]) => {
    const collapsed = new Set(groupKeys.filter((group) => !keys.includes(group)));
    setCollapsedGroups(collapsed);
    saveCollapsedGroups(collapsed);
  }, [groupKeys]);

  async function changeArchived(item: ConversationSummary, archived: boolean) {
    setError("");
    try {
      const result = await fetch(`/api/ops/conversations/${encodeURIComponent(item.id)}/archive`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ archived }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (result.status === 401) {
        handleUnauthorized(result, await result.clone().text());
        throw new Error(copy.authRequired);
      }
      if (!result.ok) {
        throw new Error(copy.requestFailedTemplate
          .replace("{status}", String(result.status))
          .replace("{message}", (await result.text()).trim() || result.statusText));
      }
      setOffset(0);
      onRefresh();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function confirmDelete(item: ConversationSummary) {
    modal.confirm({
      title: copy.conversationDeleteConfirm,
      content: copy.conversationDeleteConfirmDescription,
      okType: "danger",
      onOk: async () => {
        setError("");
        try {
          const result = await fetch(`/api/ops/conversations/${encodeURIComponent(item.id)}`, {
            method: "DELETE",
            headers: { accept: "application/json" },
            cache: "no-store",
            signal: AbortSignal.timeout(20_000),
          });
          if (result.status === 401) {
            handleUnauthorized(result, await result.clone().text());
            throw new Error(copy.authRequired);
          }
          if (!result.ok) {
            throw new Error(copy.requestFailedTemplate
              .replace("{status}", String(result.status))
              .replace("{message}", (await result.text()).trim() || result.statusText));
          }
          if (conversationIdRef.current === item.id) onConversationChange("");
          // 本地先移除：已翻页的列表刷新时只取当前页，删掉的会话会一直留在尾部。
          // offset 归零让刷新回到第一页，顺带清掉 etag。
          setConversations((current) => current.filter((entry) => entry.id !== item.id));
          setTotal((current) => Math.max(0, current - 1));
          setOffset(0);
          onRefresh();
        } catch (cause) {
          setError(errorMessage(cause));
        }
      },
    });
  }

  return (
    <aside className="conversation-sidebar" aria-label={copy.conversationList}>
      {modalContextHolder}
      {error ? <ErrorBanner message={error} /> : null}
      <div className="conversation-sidebar-heading">
        <Button className="conversation-new-button" type="primary" onClick={() => onConversationChange("")}>
          <span aria-hidden="true">+</span>
          {copy.newConversation}
        </Button>
        <Button
          className={`conversation-archived-toggle${showArchived ? " is-active" : ""}`}
          type="text"
          size="small"
          icon={<ArchiveIcon />}
          aria-label={showArchived ? copy.conversationShowActive : copy.conversationShowArchived}
          aria-pressed={showArchived}
          title={showArchived ? copy.conversationShowActive : copy.conversationShowArchived}
          onClick={() => {
            setShowArchived((value) => !value);
            setOffset(0);
          }}
        />
      </div>
      <div className="conversation-sidebar-list" ref={listRef}>
        {items.length ? (
          <ConversationList
            items={visibleItems}
            projectNames={projectNames}
            activeKey={conversationId || undefined}
            expandedGroups={expandedGroups}
            onActiveChange={handleActiveChange}
            onExpandChange={handleExpandChange}
          />
        ) : <Empty>{copy.noConversations}</Empty>}
        {/* 先展开已加载但未挂载的行，全部展开后才是向服务端取下一页。 */}
        {hidden > 0 ? (
          <Button
            className="conversation-load-more"
            type="text"
            onClick={() => setMountedRows((current) => current + conversationRowLimit)}
          >
            {copy.conversationShowMoreRows.replace("{count}", String(hidden))}
          </Button>
        ) : conversations.length < total ? (
          <Button
            className="conversation-load-more"
            type="text"
            onClick={() => {
              // 上一页还没落地时忽略再次点击：在途请求会被 effect 取消，连点会跳过中间一页。
              if (lastFetchedOffsetRef.current !== offset) return;
              // 取当前视口顶部第一条会话作为锚点；加载完成后由 effect 滚回它。
              const list = listRef.current?.querySelector<HTMLElement>(".ant-conversations");
              const top = list?.getBoundingClientRect().top ?? 0;
              const first = [...(list?.querySelectorAll<HTMLElement>("[data-conversation-id]") ?? [])]
                .find((node) => node.getBoundingClientRect().top >= top - 2);
              scrollAnchorRef.current = first?.dataset.conversationId ?? null;
              setOffset((value) => value + conversationPageSize);
            }}
          >
            {copy.loadMore}
          </Button>
        ) : null}
      </div>
    </aside>
  );
}
