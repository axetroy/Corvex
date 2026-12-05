import { useEffect, useRef, useState } from "react";
import { formatDate } from "../lib/format.js";
import type { Copy, Locale } from "../lib/i18n.js";

interface SnapshotSummary {
  requestSeq: number;
  createdAt: string;
  contextWindow: number;
  estimatedTokens: number;
  threshold: number | null;
}

interface CacheStats {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

interface Props {
  conversationId: string;
  copy: Copy;
  locale: Locale;
  refreshToken: number;
  onOpen: () => void;
}

const numberFormat = new Intl.NumberFormat("en-US");

function percent(value: number, total: number): number {
  return total > 0 ? Math.round(value / total * 1000) / 10 : 0;
}

/** 输入框下方的上下文简讯：只读取概要接口，点击可进入完整的上下文标签。 */
export function ContextBrief({ conversationId, copy, locale, refreshToken, onOpen }: Props) {
  const [latest, setLatest] = useState<SnapshotSummary>();
  const [cacheStats, setCacheStats] = useState<CacheStats>();
  const [count, setCount] = useState(0);

  // 每次刷新先取 ETag：会话上下文不变（常见：用户停在某轮等下一条消息时）则跳过
  // 全部 setState，避免 15s tick 在简讯上制造空转重渲染；内容变化才写状态。
  const etagRef = useRef<string | null>(null);
  useEffect(() => {
    etagRef.current = null;
  }, [conversationId, copy]);
  useEffect(() => {
    let active = true;
    const init: RequestInit = { cache: "no-store", headers: { accept: "application/json" } };
    if (etagRef.current) init.headers = { accept: "application/json", "if-none-match": etagRef.current };
    fetch(`/api/ops/conversations/${encodeURIComponent(conversationId)}/context`, init)
      .then(async (response) => {
        if (!active) return;
        if (response.status === 304) return; // 内容未变：保持旧简讯，不触发重渲染。
        if (!response.ok) throw new Error(String(response.status));
        const etag = response.headers.get("etag");
        if (etag) etagRef.current = etag;
        const result = (await response.json()) as { snapshots: SnapshotSummary[]; cacheStats?: CacheStats };
        setLatest(result.snapshots?.[0]);
        setCacheStats(result.cacheStats);
        setCount(result.snapshots?.length ?? 0);
      }).catch(() => {
        // 简讯是可选信息；读取失败时静默隐藏，不影响输入与发送。
        if (active) {
          etagRef.current = null;
          setLatest(undefined);
          setCacheStats(undefined);
          setCount(0);
        }
      });
    return () => { active = false; };
  }, [conversationId, copy, refreshToken]);

  if (!latest) return null;

  const usage = percent(latest.estimatedTokens, latest.contextWindow);
  const promptTokens = cacheStats
    ? cacheStats.inputTokens + cacheStats.cacheReadTokens + cacheStats.cacheWriteTokens
    : 0;
  const cacheHit = promptTokens > 0 ? percent(cacheStats!.cacheReadTokens, promptTokens) : null;
  const detail = [
    cacheHit === null ? null : `${copy.contextPanelCacheHit} ${cacheHit}%`,
    `${copy.contextPanelEstimated} ${numberFormat.format(latest.estimatedTokens)}`,
    `${copy.contextPanelWindow} ${numberFormat.format(latest.contextWindow)}`,
    `${copy.contextPanelRequests} ${count}`,
  ].filter(Boolean).join(" · ");

  return (
    <button
      type="button"
      className="conversation-context-brief"
      onClick={onOpen}
      title={detail}
      aria-label={copy.contextBriefOpen}
    >
      <span className="conversation-context-brief-label">{copy.conversationTabContext}</span>
      <span className="conversation-context-brief-bar">
        <i style={{ width: `${Math.min(100, Math.max(0, usage))}%` }} />
      </span>
      <span className="conversation-context-brief-value">{usage}%</span>
      <span className="conversation-context-brief-detail">{detail}</span>
      <span className="conversation-context-brief-time">{formatDate(latest.createdAt, copy, locale)}</span>
      <span className="conversation-context-brief-open">{copy.contextBriefOpen}</span>
    </button>
  );
}
