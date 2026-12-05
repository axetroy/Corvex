import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Dropdown, Modal, Typography } from "antd";
import { Conversations } from "@ant-design/x";
import type { ConversationItemType } from "@ant-design/x";
import { fetchJsonIfNoneMatch, handleUnauthorized } from "../lib/api.js";
import { ArchiveIcon } from "./icons.js";
import { errorMessage } from "../../../errors.js";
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
export function ConversationNavList({ conversationId, copy, refreshToken, onConversationChange, onRefresh }: Props) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState(readCollapsedGroups);
  const [error, setError] = useState("");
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

  useEffect(() => {
    let active = true;
    const isPoll = refreshToken !== 0 && offset === 0 && !showArchived;
    fetchJsonIfNoneMatch<ConversationPage>(
      `/api/ops/conversations?limit=${conversationPageSize}&offset=${offset}&archived=${showArchived}`,
      copy,
      isPoll ? listEtagRef.current : null,
    )
      .then((result) => {
        // 304：列表没有变化，直接保留现有状态，连比较带重渲染一起省掉。
        if (!active || result.notModified) return;
        listEtagRef.current = result.etag;
        const page = result.value;
        if (isPoll) {
          // 轮询刷新：只有条目或总数真正变化才写状态，避免每次 tick 重建
          // 列表项的 useMemo 缓存（15s 空转重渲染的来源）。
          setConversations((current) => {
            const sameLength = current.length === page.items.length;
            const sameContent = sameLength && current.every((item, index) =>
              JSON.stringify(item) === JSON.stringify(page.items[index]));
            if (sameContent) return current;
            return page.items;
          });
          setTotal((current) => (current === page.total ? current : page.total));
          return;
        }
        setConversations((current) => {
          if (offset === 0) return page.items;
          const byId = new Map(current.map((item) => [item.id, item]));
          for (const item of page.items) byId.set(item.id, item);
          return [...byId.values()];
        });
        setTotal(page.total);
      })
      .catch((cause: unknown) => active && setError(errorMessage(cause)));
    return () => { active = false; };
  }, [copy, offset, refreshToken, showArchived]);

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

  const sorted = useMemo(
    () => [...conversations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    [conversations],
  );
  // 列表项（含 Dropdown/JSX）只在数据或 copy 变化时重建；App 每 15s 的刷新 tick
  // 会让 NavList 重渲染，缓存避免每次都重建全部会话项。
  const { items, groupKeys, projectNames } = useMemo(() => {
    const projectNames = new Map<string, string>();
    const items: ConversationItemType[] = sorted.map((item) => {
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
  }, [sorted, copy]);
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
            items={items}
            projectNames={projectNames}
            activeKey={conversationId || undefined}
            expandedGroups={expandedGroups}
            onActiveChange={handleActiveChange}
            onExpandChange={handleExpandChange}
          />
        ) : <Empty>{copy.noConversations}</Empty>}
        {conversations.length < total ? (
          <Button
            className="conversation-load-more"
            type="text"
            onClick={() => {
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
