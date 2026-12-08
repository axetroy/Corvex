import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import type { Layout } from "react-resizable-panels";
import { Alert, Button, Modal, Space, Tabs, Tag, Typography } from "antd";
import { Actions, Bubble, Prompts, Sender, Welcome } from "@ant-design/x";
import type { BubbleItemType, PromptsItemType } from "@ant-design/x";
import { XMarkdown } from "@ant-design/x-markdown";
import { markdownCodeComponents } from "../components/MarkdownCode.js";
import "./ConversationsPage.css";
import { fetchJson, fetchJsonIfNoneMatch, fetchText, handleUnauthorized, sendBinary, sendJson } from "../lib/api.js";
import { imageUploadMaxBytes, maxUploadsPerMessage, uploadContentType, uploadUrl, type PendingAttachment } from "../../../upload-constants.js";
import { compressImageForUpload } from "../lib/image-compress.js";
import { formatStorageBytes as formatBytes } from "../lib/storage.js";
import { streamConversationTurn } from "../lib/stream.js";
import { resolveWaitingSince, resolveWaitingStage } from "../lib/conversationWaiting.js";
import { mergeContextNotice, replaceToolCall, updateLastSegment } from "../lib/conversationTimelineMerge.js";
import { transcriptWindowSize, transcriptWindowStart } from "../lib/transcriptWindow.js";
import { expiredPendingReplies, type PendingReply } from "../lib/pendingReplies.js";
import { normalizeAssistantText } from "../lib/message-text.js";
import { useTurnNotifications } from "../lib/useTurnNotifications.js";
import { useVisibilityGatedInterval } from "../lib/useVisibilityGatedInterval.js";
import { errorMessage } from "../../../errors.js";
import { formatDate, formatOutputTps, formatTokenCount, formatTraceDuration } from "../lib/format.js";
import type { Copy, Locale } from "../lib/i18n.js";
import type { ConversationDetail, ConversationMessage, ConversationProgress, ConversationSkill, ConversationStreamContext, ConversationStreamEvent, ConversationStreamTool, ScheduledTaskCard } from "../lib/types.js";
import { isTransientContextNotice, type ConversationFollowUp } from "../../../model.js";
import { welcomePromptGroups, welcomePromptText } from "../lib/conversationPrompts.js";
import { appendInputHistory, readInputHistory, writeInputHistory } from "../lib/inputHistory.js";
import { ConversationTimeline, type ConversationTimelineSegment } from "../components/ConversationTimeline.js";
import { MiddleEllipsis } from "../components/MiddleEllipsis.js";
import { ContextPanel } from "../components/ContextPanel.js";
import { ContextBrief } from "../components/ContextBrief.js";
import { ComposerModelPicker } from "../components/ComposerModelPicker.js";
import { BranchPicker } from "../components/BranchPicker.js";
import { displayModelName } from "../lib/modelLabel.js";
import { ProjectPicker } from "../components/ProjectPicker.js";
import { RepositoryInfoPopover } from "../components/RepositoryInfoPopover.js";
import { BookIcon, FileIcon, FilesIcon, RocketIcon, ScrollBottomIcon, SearchIcon, StopIcon, WrenchIcon } from "../components/icons.js";
import { ConversationFilePanel } from "../components/ConversationFilePanel.js";
import { ExecutionHistoryTab } from "../components/ExecutionHistoryTab.js";
import { applyExecDelta, createExecDisplay, replayExecsFromProcess, commandFromToolInput, type ExecDisplay } from "../components/execDisplay.js";
import { ConversationGitGraph } from "../components/ConversationGitGraph.js";
import { ConversationGitChanges } from "../components/ConversationGitChanges.js";
import { ConversationCheckpointMarker } from "../components/ConversationCheckpointMarker.js";
import { ConversationTurnNav } from "../components/ConversationTurnNav.js";
import { ScheduledTaskCardView } from "../components/ScheduledTaskCardView.js";
import { ImagePreview } from "../components/ImagePreview.js";

const CodeViewer = lazy(() => import("../components/CodeViewer.js").then((module) => ({ default: module.CodeViewer })));
// 三个次要对话子标签按点开加载，避免首屏就下载 trace(stats/records) 的 cytoscape/mermaid 依赖链。
const ConversationTraceTab = lazy(() => import("../components/ConversationTraceTab.js").then((module) => ({ default: module.ConversationTraceTab })));
const ConversationStatsTab = lazy(() => import("../components/ConversationStatsTab.js").then((module) => ({ default: module.ConversationStatsTab })));
const ConversationRecordsTab = lazy(() => import("../components/ConversationRecordsTab.js").then((module) => ({ default: module.ConversationRecordsTab })));
import type { ProjectOption } from "../lib/projectPicker.js";
import { ErrorBanner, ExpandableText } from "../components/common.js";

interface Props {
  conversationId: string;
  copy: Copy;
  locale: Locale;
  refreshToken: number;
  /** 用户偏好：滚动长回答时是否吸顶当前提问。 */
  stickyQuestion?: boolean;
  onUpdated: (value: string) => void;
  onRefresh: () => void;
  onConversationChange: (conversationId: string) => void;
}

/** 对话详情右侧的标签：对话流、调用记录、轮次轨迹与用量统计。 */
type ConversationDetailTab = "chat" | "records" | "trace" | "context" | "stats" | "changes" | "git" | "executions";

/** localStorage 中保存工作区/文件面板布局的键名（由 react-resizable-panels 管理）。 */
const panelLayoutKey = "corvex-ops-conversation-panels-layout";
const workspacePanelId = "workspace";
const filesPanelId = "files";

/** 读取已保存的面板布局；无效数据回退为默认布局。 */
function readPanelLayout(): Layout | undefined {
  try {
    const raw = window.localStorage.getItem(panelLayoutKey);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Layout;
    // 旧布局还带有 conversation-list 面板；列表已移入左侧导航，丢弃旧键避免面板 ID 不匹配。
    const cleaned = Object.fromEntries(
      Object.entries(parsed).filter(([key]) => key === workspacePanelId || key === filesPanelId),
    ) as Layout;
    if (Object.keys(cleaned).length > 0 && Object.values(cleaned).every(
      (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100,
    )) return cleaned;
  } catch (error) {
    window.console.warn("read conversation panel layout failed", error);
  }
  return undefined;
}

/** 保存面板布局；写入失败只记录告警。 */
function savePanelLayout(layout: Layout): void {
  try {
    window.localStorage.setItem(panelLayoutKey, JSON.stringify(layout));
  } catch (error) {
    window.console.warn("save conversation panel layout failed", error);
  }
}

/** 消息处理状态对应的界面文案；完成状态不展示徽标。 */
function messageStatus(message: ConversationMessage, copy: Copy): string {
  if (message.status === "queued") return copy.statuses.queued;
  if (message.status === "running") return copy.statuses.running;
  if (message.status === "failed") return copy.statuses.failed;
  return "";
}

/**
 * 等待模型首个输出时的动态反馈：脉冲圆点 + 已等待秒数。
 * 超过阈值后换成安抚文案（并改变配色与节奏），让用户知道系统仍在等待且有停止出口。
 */
function ModelWaiting({ since, copy }: { since: number; copy: Copy }) {
  const [elapsedMs, setElapsedMs] = useState(() => Math.max(0, Date.now() - since));
  useEffect(() => {
    setElapsedMs(Math.max(0, Date.now() - since));
    const timer = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - since));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [since]);
  const stage = resolveWaitingStage(elapsedMs);
  const label = stage === "long"
    ? copy.conversationWaitingLong
    : stage === "slow"
      ? copy.conversationWaitingSlow
      : copy.conversationThinkingPending;
  return (
    <div className={`conversation-pending is-${stage}`} role="status">
      <span className="conversation-pending-dots" aria-hidden="true"><i /><i /><i /></span>
      <span aria-live="polite">{label}</span>
      {/* 秒数每秒变化，不进入无障碍播报，避免反复朗读。 */}
      <span className="conversation-pending-elapsed" aria-hidden="true">{Math.floor(elapsedMs / 1_000)}s</span>
    </div>
  );
}

/** 子代理状态文案；cancelled 与 failed 分开显示，避免用户把主动停止误认为出错。 */
function subagentStatusLabel(status: string, copy: Copy): string {
  if (status === "completed") return copy.subagentStatusCompleted;
  if (status === "failed") return copy.subagentStatusFailed;
  if (status === "cancelled") return copy.subagentStatusCancelled;
  return copy.subagentStatusRunning;
}

/** 单个子代理卡片：状态、实时活动轨迹、运行中追加指令与单独停止。 */
function SubagentCard({
  item,
  copy,
  onSteer,
  onCancel,
}: {
  item: Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"];
  copy: Copy;
  onSteer?: (runId: string, text: string) => Promise<"steered" | "buffered">;
  onCancel?: (runId: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"steer" | "stop" | null>(null);
  const [notice, setNotice] = useState("");
  const running = item.status === "running";
  // 运行中默认展开实时过程；结束后自动收起，用户可再手动展开查看完整输出。
  const [open, setOpen] = useState(running);
  useEffect(() => {
    if (!running) setOpen(false);
  }, [running]);
  const hasDetail = Boolean((item.steps && item.steps.length > 0) || item.result || item.error);
  const stop = async () => {
    if (!onCancel || busy) return;
    setBusy("stop");
    setNotice("");
    try {
      await onCancel(item.id);
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };
  const submitSteer = async () => {
    const text = draft.trim();
    if (!onSteer || !text || busy) return;
    setBusy("steer");
    setNotice("");
    try {
      const delivery = await onSteer(item.id, text);
      setDraft("");
      if (delivery === "buffered") setNotice(copy.subagentSteerBuffered);
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={`conversation-subagent is-${item.status}${open ? " is-open" : ""}`}>
      <div className="conversation-subagent-head">
        <span className="conversation-subagent-role">{item.name}</span>
        <span className="conversation-subagent-status">{subagentStatusLabel(item.status, copy)}</span>
        {item.durationMs !== undefined
          ? <span className="conversation-subagent-elapsed">{Math.floor(item.durationMs / 1_000)}s</span>
          : null}
        {hasDetail ? (
          <button
            type="button"
            className="conversation-subagent-toggle"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? copy.conversationMessageCollapse : copy.conversationMessageExpand}
          </button>
        ) : null}
        {running && onCancel ? (
          <button
            type="button"
            className="conversation-subagent-stop"
            disabled={busy !== null}
            title={copy.subagentStop}
            onClick={() => void stop()}
          >
            {busy === "stop" ? copy.subagentStopping : copy.subagentStop}
          </button>
        ) : null}
      </div>
      <div className="conversation-subagent-task">{item.task}</div>
      {open && hasDetail ? (
        <div className="conversation-subagent-detail">
          {item.steps && item.steps.length > 0 ? (
            <div className="conversation-subagent-steps" aria-label={copy.subagentActivityLabel}>
              {item.steps.map((step) => (
                <div className={`conversation-subagent-step is-${step.kind}${step.status ? ` is-${step.status}` : ""}`} key={step.id}>
                  <span className="conversation-subagent-step-kind">
                    {step.kind === "steer" ? copy.subagentSteer : step.kind === "tool" ? copy.subagentStepTool : copy.subagentStepText}
                  </span>
                  <span className="conversation-subagent-step-text">{step.text}</span>
                </div>
              ))}
            </div>
          ) : running ? <div className="conversation-subagent-empty">{copy.subagentNoActivity}</div> : null}
          {item.result ? <div className="conversation-subagent-result">{item.result}</div> : null}
          {item.error && item.status !== "cancelled"
            ? <div className="conversation-subagent-error">{item.error}</div>
            : null}
        </div>
      ) : null}
      {running && onSteer ? (
        <div className="conversation-subagent-steer">
          <input
            className="conversation-subagent-steer-input"
            value={draft}
            maxLength={4_000}
            placeholder={copy.subagentSteerPlaceholder}
            title={copy.subagentSteerHint}
            disabled={busy !== null}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void submitSteer();
              }
            }}
          />
          <button
            type="button"
            className="conversation-subagent-steer-send"
            disabled={busy !== null || !draft.trim()}
            onClick={() => void submitSteer()}
          >
            {busy === "steer" ? copy.subagentSteering : copy.subagentSteer}
          </button>
        </div>
      ) : null}
      {notice ? <div className="conversation-subagent-notice" role="status">{notice}</div> : null}
    </div>
  );
}

/**
 * 单条助手正文的 Markdown 渲染。单独抽成 memo 组件：文本不变时跳过重渲染，
 * 避免流式刷新 / 轮询时把历史轮次的 Markdown 全部重新解析。
 */
const AssistantMarkdown = memo(function AssistantMarkdown({
  text, codeComponentsProps,
}: {
  text: string;
  codeComponentsProps: ReturnType<typeof buildCodeComponentsProps>;
}) {
  return (
    <XMarkdown
      content={text}
      escapeRawHtml
      openLinksInNewTab
      components={markdownCodeComponents}
      componentsProps={codeComponentsProps}
    />
  );
});

/** 构造传给 Markdown 代码组件的稳定 props；仅在 copy 变化时重建。 */
function buildCodeComponentsProps(copy: Copy) {
  return {
    code: {
      copy,
      copiedLabel: copy.codeCopied,
      failedLabel: copy.codeCopyFailed,
      diagramLoadingLabel: copy.diagramLoading,
      diagramFailedLabel: copy.diagramFailed,
    },
  };
}

/** 单条消息的正文：助手回复按 Markdown 渲染并提供复制，用户消息保持纯文本。 */
const MessageContent = memo(function MessageContent({
  message,
  copy,
  streaming,
  timeline,
  waitingSince,
  progress,
  deadline,
  subagents,
  onSubagentSteer,
  onSubagentCancel,
  onSuggestion,
  showSuggestions,
  execs,
  conversationId,
  cards,
  cardKeys,
  locale,
  onPreviewAttachment,
}: {
  message: ConversationMessage;
  copy: Copy;
  locale: Locale;
  conversationId?: string;
  /** 计划任务工具的结构化结果；在过程块之外始终可见，可点击跳转管理页。 */
  cards?: readonly ScheduledTaskCard[];
  /** 历史计划任务卡片的稳定身份；同一条消息在详情未变时引用不变。 */
  cardKeys?: readonly string[];
  /** 点击消息里的附件时打开预览。 */
  onPreviewAttachment?: (item: { id: string; filename: string; mime: string; draft?: boolean }) => void;
  streaming?: boolean;
  timeline: readonly ConversationTimelineSegment[];
  waitingSince?: number | null;
  /** 长任务进度快照；仅在流式期间展示。 */
  progress?: ConversationProgress;
  deadline?: Extract<ConversationStreamEvent, { type: "deadline" }>["deadline"];
  subagents?: ReadonlyArray<Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"]>;
  /** 运行中给单个子代理追加指令；返回 buffered 时提示可能未送达。 */
  onSubagentSteer?: (runId: string, text: string) => Promise<"steered" | "buffered">;
  /** 运行中单独停止某个子代理；不传时不渲染停止按钮。 */
  onSubagentCancel?: (runId: string) => Promise<void>;
  onSuggestion?: (text: string) => void;
  /** 命令终端状态：execId → 显示条目；流式期间用实时状态，刷新后从落库输出还原。 */
  execs?: ReadonlyMap<string, ExecDisplay>;
  /** 只有最新一轮的回答才展示建议；用户发起下一轮后旧建议过期。 */
  showSuggestions?: boolean;
}) {
  const [messageExpanded, setMessageExpanded] = useState(false);
  const codeComponentsProps = useMemo(() => buildCodeComponentsProps(copy), [copy]);
  const renderAssistantText = useCallback((text: string) => (
    <AssistantMarkdown text={text} codeComponentsProps={codeComponentsProps} />
  ), [codeComponentsProps]);
  if (message.role === "user") {
    const isLong = message.content.split("\n").length > 8 || message.content.length > 800;
    const clamped = isLong && !messageExpanded;
    return (
      <div className="conversation-message-text" data-turn-id={message.id}>
        <span className={`conversation-message-text-body${clamped ? " is-clamped" : ""}`}>{message.content}</span>
        {isLong ? (
          <button
            type="button"
            className="conversation-message-expand"
            onClick={() => setMessageExpanded((value) => !value)}
          >
            {messageExpanded ? copy.conversationMessageCollapse : copy.conversationMessageExpand}
          </button>
        ) : null}
        {message.attachments.length ? (
          <div className="conversation-message-attachments">
            {message.attachments.map((attachment) => (
              <span
                className="conversation-message-attachment"
                key={attachment.id}
                title={attachment.filename}
                role="button"
                tabIndex={0}
                onClick={() => onPreviewAttachment?.(attachment)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onPreviewAttachment?.(attachment);
                  }
                }}
              >
                {attachment.mime.startsWith("image/") && conversationId ? (
                  <img
                    src={`/api/ops/conversations/${encodeURIComponent(conversationId)}/uploads/${encodeURIComponent(attachment.id)}/image`}
                    alt=""
                    onError={(event) => { event.currentTarget.style.display = "none"; }}
                  />
                ) : <FileIcon />}
                <span>{attachment.filename}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }
  // 回复仍在校验/生成中时不提供复制，避免复制到半成品内容。
  const settled = message.status === "completed" || message.status === "failed";
  return (
    <div className={`conversation-message-markdown${streaming && message.content ? " is-streaming" : ""}`}>
      {/* 先按发生顺序展示每次思考与工具调用，再展示最终回答。 */}
      <ConversationTimeline
        segments={timeline}
        active={Boolean(streaming)}
        copy={copy}
        execs={execs}
        conversationId={conversationId}
        turnId={message.turnId ?? undefined}
        finalText={message.content}
        renderAssistantText={renderAssistantText}
        beforeFinal={subagents && subagents.length > 0 ? (
          <div className="conversation-subagents">
            {subagents.map((item) => (
              <SubagentCard
                item={item}
                copy={copy}
                key={item.id}
                onSteer={onSubagentSteer}
                onCancel={onSubagentCancel}
              />
            ))}
          </div>
        ) : undefined}
      />
      {cards?.map((card, index) => (
        <ScheduledTaskCardView
          key={cardKeys?.[index] ?? `${message.id}-card-${index}`}
          card={card}
          copy={copy}
          locale={locale}
        />
      ))}
      {/* 放在过程块之后，长过程滚动时仍贴近屏幕底部；每次模型调用都会重新出现。 */}
      {streaming && waitingSince !== null && waitingSince !== undefined ? (
        <ModelWaiting since={waitingSince} copy={copy} />
      ) : null}
      {streaming && (progress || deadline) ? (
        <div className="conversation-progress" role="status" aria-live="off">
          {[
            progress
              ? `${progress.round}${progress.maxRounds ? `/${progress.maxRounds}` : ""} rounds · ${progress.toolCalls}${progress.maxToolCalls ? `/${progress.maxToolCalls}` : ""} tools · ${progress.outputTokens} tok · ${Math.floor(progress.elapsedMs / 1_000)}s`
              : "",
            deadline
              ? `${deadline.kind === "wall" ? "wall" : "idle"} left ${Math.ceil(deadline.remainingMs / 1_000)}s`
              : "",
            progress?.dailyTokenRemainingRatio !== undefined
              ? `day tokens ${Math.round(progress.dailyTokenRemainingRatio * 100)}%`
              : "",
            progress?.dailyCostRemainingRatio !== undefined
              ? `day cost ${Math.round(progress.dailyCostRemainingRatio * 100)}%`
              : "",
          ].filter(Boolean).join(" · ")}
        </div>
      ) : null}
      {settled ? (
        <div className="conversation-message-actions">
          <Actions
            variant="borderless"
            items={[
              {
                key: "copy",
                label: copy.copyMessage,
                actionRender: <Actions.Copy text={message.content} />,
              },
            ]}
          />
          {message.tps !== null ? (
            <Typography.Text type="secondary" className="conversation-message-metric" title={copy.traceTps}>
              <span className="conversation-message-metric-label">{copy.conversationMessageTps}</span>{" "}
              {formatOutputTps(message.tps, copy)}
            </Typography.Text>
          ) : null}
          {message.cacheHitRate !== null && message.cacheTokens ? (
            <Typography.Text
              type="secondary"
              className="conversation-message-metric"
              title={copy.conversationMessageCacheHint
                .replace("{read}", formatTokenCount(message.cacheTokens.read))
                .replace("{total}", formatTokenCount(
                  message.cacheTokens.input + message.cacheTokens.read + message.cacheTokens.write,
                ))}
            >
              <span className="conversation-message-metric-label">{copy.conversationMessageCache}</span>{" "}
              {message.cacheHitRate}%
            </Typography.Text>
          ) : null}
          {message.durationMs !== null ? (
            <Typography.Text type="secondary" className="conversation-message-metric" title={copy.duration}>
              <span className="conversation-message-metric-label">{copy.conversationMessageDuration}</span>{" "}
              {formatTraceDuration(message.durationMs, copy)}
            </Typography.Text>
          ) : null}
          {message.model ? (
            <Typography.Text type="secondary" className="conversation-message-model">{displayModelName(message.model)}</Typography.Text>
          ) : null}
        </div>
      ) : null}
      {settled && showSuggestions && message.suggestions.length > 0 && onSuggestion ? (
        <div className="conversation-followup-suggestions" aria-label={copy.suggestNextStep}>
          <span className="conversation-followup-suggestions-label">{copy.suggestNextStep}</span>
          {message.suggestions.map((text) => (
            <button
              key={text}
              type="button"
              className="conversation-followup-suggestion"
              title={text}
              onClick={() => onSuggestion(text)}
            >
              {text}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
});



/**
 * 构造单条消息的气泡描述项（含其检查点分隔项），返回 BubbleItemType[] 供 Bubble.List 消费。
 * 每条消息正文走 memo 组件 MessageContent：文本不变时跳过重渲染，避免流式刷新 / 轮询时
 * 把历史轮次的 Markdown 全部重新解析。历史段数组引用在流式期间保持稳定（见 historyBubbleItems）。
 */
function buildMessageBubble({
  message,
  previousTurnId,
  conversationId,
  timeline,
  execs,
  cards,
  cardKeys,
  streaming,
  sticky,
  lastMessage,
  copy,
  locale,
  waitingSince,
  progress,
  deadline,
  subagents,
  onConversationChange,
  onCheckpointChanged,
  onPreviewAttachment,
  onSuggestion,
  onSubagentSteer,
  onSubagentCancel,
}: {
  message: ConversationMessage;
  previousTurnId?: string;
  conversationId?: string;
  timeline: readonly ConversationTimelineSegment[];
  execs: Map<string, ExecDisplay> | undefined;
  cards: readonly ScheduledTaskCard[];
  cardKeys?: readonly string[];
  streaming: boolean;
  sticky: boolean;
  lastMessage: boolean;
  copy: Copy;
  locale: Locale;
  waitingSince?: number | null;
  progress?: ConversationProgress;
  deadline?: Extract<ConversationStreamEvent, { type: "deadline" }>["deadline"];
  subagents?: ReadonlyArray<Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"]>;
  onConversationChange: (conversationId: string) => void;
  onCheckpointChanged: () => void;
  onPreviewAttachment: (item: { id: string; filename: string; mime: string; draft?: boolean }) => void;
  onSuggestion: (text: string) => void;
  onSubagentSteer?: (runId: string, text: string) => Promise<"steered" | "buffered">;
  onSubagentCancel?: (runId: string) => Promise<void>;
}) {
  // 分割项必须独立于用户气泡，否则会挤在消息文本里。
  const checkpointItems: BubbleItemType[] = message.role === "user" && previousTurnId && conversationId
    ? [{
        key: `checkpoint-${message.id}`,
        role: "divider",
        content: (
          <ConversationCheckpointMarker
            key={`checkpoint-${message.id}`}
            conversationId={conversationId}
            turnId={previousTurnId}
            copy={copy}
            onConversationChange={onConversationChange}
            onChanged={onCheckpointChanged}
          />
        ),
      }]
    : [];
  const bubble: BubbleItemType = {
    key: message.id,
    role: message.role === "user" ? "user" : "ai",
    header: (
      <Space size={8} wrap>
        <Typography.Text strong>{message.role === "user" ? copy.userRole : copy.assistantRole}</Typography.Text>
        <Typography.Text type="secondary">{formatDate(message.createdAt, copy, locale)}</Typography.Text>
        {messageStatus(message, copy) ? <Tag>{messageStatus(message, copy)}</Tag> : null}
      </Space>
    ),
    content: <MessageContent
      message={message}
      copy={copy}
      locale={locale}
      cards={cards}
      cardKeys={cardKeys}
      onPreviewAttachment={onPreviewAttachment}
      streaming={streaming}
      timeline={timeline}
      waitingSince={streaming ? waitingSince : null}
      progress={streaming ? progress : undefined}
      deadline={streaming ? deadline : undefined}
      subagents={message.turnId ? subagents : undefined}
      onSubagentSteer={streaming ? onSubagentSteer : undefined}
      onSubagentCancel={streaming ? onSubagentCancel : undefined}
      execs={execs}
      conversationId={conversationId}
      onSuggestion={onSuggestion}
      showSuggestions={lastMessage}
    />,
    // 只让当前轮次对应的用户气泡吸顶：多个同时 sticky 会互相重叠成一团。
    ...(sticky ? { classNames: { root: "conversation-sticky-user-bubble" } } : {}),
    // 首 token 前的等待提示由 MessageContent 自己渲染，避免与 Bubble 的 loading 重复。
    loading: false,
  };
  return [...checkpointItems, bubble];
}

export function ConversationsPage({
  conversationId, copy, locale, refreshToken, stickyQuestion = true,
  onUpdated, onRefresh, onConversationChange,
}: Props) {
  const [selectedConversationId, setSelectedConversationId] = useState(conversationId);
  const selectedConversationIdRef = useRef(conversationId);
  const [conversation, setConversation] = useState<ConversationDetail>();
  /** 刚发出、详情里还没出现的轮次：会话 id → 轮次。超时后释放并给一条可重试的提示。 */
  const pendingReplyTurns = useRef(new Map<string, PendingReply>());
  const [pendingReplyConversations, setPendingReplyConversations] = useState<Set<string>>(() => new Set());
  /** 超时仍未出现的消息：保留原文供用户重发，轮次若迟到出现则自动收起提示。 */
  const [stalledReply, setStalledReply] = useState<{ conversationId: string; turnId: string; message: string } | null>(null);
  const stalledReplyRef = useRef(stalledReply);
  stalledReplyRef.current = stalledReply;
  const [pollToken, setPollToken] = useState(0);
  /** 插话送达状态提示：queued 等待模型处理，delivered 已进入上下文，短暂展示后消失。 */
  const [interjectNotice, setInterjectNotice] = useState<"queued" | "delivered" | null>(null);
  const [followUps, setFollowUps] = useState<ConversationFollowUp[]>([]);
  const followUpStateRef = useRef<{ conversationId: string; count: number } | null>(null);
  const [error, setError] = useState("");
  const [uploadNotice, setUploadNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [showCreate, setShowCreate] = useState(!conversationId);
  const [project, setProject] = useState<ProjectOption>();
  const [selectedBranch, setSelectedBranch] = useState("");
  const [draftMessage, setDraftMessage] = useState("");
  const [inputHistory, setInputHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [skills, setSkills] = useState<ConversationSkill[]>([]);
  const [commandIndex, setCommandIndex] = useState(0);
  const composerRef = useRef<React.ElementRef<typeof Sender>>(null);
  const commandMenuRef = useRef<HTMLDivElement>(null);
  const draftBeforeHistory = useRef("");
  const historyNavigation = useRef(false);
  const historyKey = `corvex-ops-input-history:${selectedConversationId || "new"}`;
  useEffect(() => {
    setInputHistory(readInputHistory(window.localStorage, historyKey));
    setHistoryIndex(-1);
    draftBeforeHistory.current = "";
  }, [historyKey]);
  useEffect(() => {
    let active = true;
    fetchJson<{ items: ConversationSkill[] }>("/api/ops/skills", copy)
      .then((result) => { if (active) setSkills(result.items ?? []); })
      .catch(() => { if (active) setSkills([]); });
    return () => { active = false; };
  }, [copy, refreshToken]);
  const [detailTab, setDetailTab] = useState<ConversationDetailTab>("chat");
  const [repoInfoOpen, setRepoInfoOpen] = useState(false);
  const [savedLayout] = useState(readPanelLayout);
  const [filesCollapsed, setFilesCollapsed] = useState((savedLayout?.[filesPanelId] ?? 0) === 0);
  const filesPanelRef = usePanelRef();
  const replySubmitting = useRef(false);
  /** 已上传、等待随下一条消息发送的附件；切换会话时清空，避免串到别的对话。 */
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  /** 服务端运行时限额；拉取失败时退回默认常量，避免阻塞输入框。 */
  const [uploadLimits, setUploadLimits] = useState({
    maxBytes: 256 * 1024, maxPerMessage: maxUploadsPerMessage, visionSupported: false,
  });
  const [draggingAttachment, setDraggingAttachment] = useState(false);
  /** 正在预览的附件；文本走 Monaco 只读，图片走 ImagePreview。 */
  const [previewing, setPreviewing] = useState<{ id: string; filename: string; mime: string; draft?: boolean } | null>(null);
  const [previewText, setPreviewText] = useState("");
  const [previewError, setPreviewError] = useState("");
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  /** 正在流式输出的轮次与累计正文；仅在轮次运行中展示，落库后以详情为准。 */
  const [streamedReply, setStreamedReply] = useState<{ turnId: string; text: string }>();
  /** 逐条思考与工具调用按轮次留在本次页面会话里，结束后仍可展开查看。 */
  const [timelineByTurn, setTimelineByTurn] = useState<Record<string, ConversationTimelineSegment[]>>({});
  /** 本页收到的计划任务结构化卡片，按轮次索引；刷新后由过程快照还原。 */
  const [scheduleCardsByTurn, setScheduleCardsByTurn] = useState<Record<string, ScheduledTaskCard[]>>({});
  /** 命令执行状态：execId（工具调用 ID）→ 终端显示条目，由 SSE exec 事件逐段更新。 */
  const [execsByTurn, setExecsByTurn] = useState<Record<string, Map<string, ExecDisplay>>>({});
  /** 对话流滚动容器：未滚离底部时跟随新内容，向上翻阅时不打断阅读。 */
  const transcriptPaneRef = useRef<HTMLDivElement>(null);
  const pinnedToBottom = useRef(true);
  /** 上一次测量到的 scrollTop：只有向上滚动才算用户离开底部。 */
  const lastScrollTopRef = useRef(0);
  /** 上一次测量到的 scrollHeight：内容变矮造成的 scrollTop 回退不是用户上翻。 */
  const lastScrollHeightRef = useRef(0);
  /**
   * 贴底并同步方向基准。
   * 基准必须跟着程序化滚动一起更新：后台标签页里测量被节流时，旧基准会把这次
   * 向后滚动或下一条会话的短内容误判成「用户上翻」，跟随就永久关掉了。
   */
  const pinTranscriptToBottom = useCallback((pane: HTMLDivElement) => {
    pane.scrollTop = pane.scrollHeight;
    pinnedToBottom.current = true;
    lastScrollTopRef.current = pane.scrollTop;
    lastScrollHeightRef.current = pane.scrollHeight;
  }, []);
  /** 记录上一次的对话与标签，用于识别「切换」并在切换时回到最新消息。 */
  const lastTranscriptNav = useRef({ conversationId: "", tab: "" as ConversationDetailTab });
  /** 切换导航后等待新 transcript 挂载再强制滚到底部的标记。 */
  const forceScrollToLatest = useRef(false);
  /** 已挂载的滚动容器节点：贴底观察要等 rc-tabs 真正挂载后才能绑定。 */
  const [transcriptPaneNode, setTranscriptPaneNode] = useState<HTMLDivElement | null>(null);
  /**
   * 切回 Chat 时 rc-tabs 会先跑 effect、后挂载 pane，普通 effect 看不到节点；
   * 用 ref 回调在新节点挂载的瞬间消费标记并滚到底部。
   */
  const attachTranscriptPane = useCallback((node: HTMLDivElement | null) => {
    transcriptPaneRef.current = node;
    setTranscriptPaneNode(node);
    // 新 pane 从顶部开始：方向上翻的基准必须重算，不能拿上一份内容的滚动位置比较。
    lastScrollTopRef.current = node?.scrollTop ?? 0;
    lastScrollHeightRef.current = node?.scrollHeight ?? 0;
    if (!node || !forceScrollToLatest.current || detailTab !== "chat") return;
    forceScrollToLatest.current = false;
    pinTranscriptToBottom(node);
    setShowScrollBottom(false);
  }, [detailTab, pinTranscriptToBottom]);
  /** 离开底部一段距离后显示「滚动到底部」，避免刚打开对话就弹出按钮。 */
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [activeTurnNavId, setActiveTurnNavId] = useState("");
  const { request: requestNotifications, notify: notifyTurn } = useTurnNotifications();
  // 确认弹窗必须挂在 ConfigProvider 内，否则拿不到主题与 CSP nonce，样式会被浏览器拦掉。
  const [modal, modalContextHolder] = Modal.useModal();

  useEffect(() => {
    selectedConversationIdRef.current = conversationId;
    setSelectedConversationId(conversationId);
    setConversation(undefined);
    setShowCreate(!conversationId);
    setDraftMessage("");
    setAttachments([]);
    setDetailTab("chat");
    setError("");
    setTimelineByTurn({});
    setStalledReply(null);
    pinnedToBottom.current = true;
  }, [conversationId]);


  /** 详情响应的 ETag：轮询命中 304 时跳过反序列化与 setState，整段历史不重建。 */
  const detailEtagRef = useRef<string | null>(null);
  // 切换会话或界面语言后系统提示词与内容都会变，旧的 ETag 不能再用。
  useEffect(() => {
    detailEtagRef.current = null;
  }, [selectedConversationId, copy]);

  useEffect(() => {
    if (!selectedConversationId) {
      setConversation(undefined);
      return;
    }
    let active = true;
    fetchJsonIfNoneMatch<ConversationDetail>(
      `/api/ops/conversations/${encodeURIComponent(selectedConversationId)}`,
      copy,
      detailEtagRef.current,
    )
      .then((result) => {
        // 304：内容没变，保留现有对象，避免轮询制造无意义的整棵对话树重渲染。
        if (!active || result.notModified) return;
        detailEtagRef.current = result.etag;
        const value = result.value;
        setConversation(value);
        const pendingTurn = pendingReplyTurns.current.get(value.id);
        if (pendingTurn && value.messages.some((message) => message.turnId === pendingTurn.turnId)) {
          pendingReplyTurns.current.delete(value.id);
          setPendingReplyConversations((current) => {
            const next = new Set(current);
            next.delete(value.id);
            return next;
          });
        }
        // 超时提示可能等来迟到的轮次：它真出现了就收起「可能没有开始」的告警。
        const stalled = stalledReplyRef.current;
        if (stalled && stalled.conversationId === value.id &&
          value.messages.some((message) => message.turnId === stalled.turnId)) {
          setStalledReply(null);
        }
        setError("");
        onUpdated(new Date().toISOString());
      })
      .catch((cause: unknown) => active && setError(errorMessage(cause)));
    return () => {
      active = false;
    };
  }, [copy, selectedConversationId, refreshToken, pollToken, onUpdated]);

  /**
   * 刚发出的轮次迟迟不出现：回执可能丢了，或轮次已被服务端清理。
   * 超时后解除「正在发送」的阻塞，并在当前会话给出可重试的提示；
   * 否则用户既发不出新消息，也停不掉一个并不存在的轮次。
   */
  useEffect(() => {
    if (pendingReplyConversations.size === 0) return;
    const check = () => {
      const expired = expiredPendingReplies(pendingReplyTurns.current, Date.now());
      if (expired.length === 0) return;
      for (const conversationId of expired) {
        const item = pendingReplyTurns.current.get(conversationId);
        pendingReplyTurns.current.delete(conversationId);
        // 只提示当前打开的会话；其它会话下次打开时已经不再阻塞。
        if (item && conversationId === selectedConversationIdRef.current) {
          setStalledReply({ conversationId, turnId: item.turnId, message: item.message });
        }
      }
      setPendingReplyConversations((current) => {
        const next = new Set(current);
        for (const conversationId of expired) next.delete(conversationId);
        return next;
      });
    };
    // 进入页面时先查一次，之后按秒级粒度轮询即可。
    check();
    const timer = window.setInterval(check, 5_000);
    return () => window.clearInterval(timer);
  }, [pendingReplyConversations]);

  const currentConversation = conversation?.id === selectedConversationId && selectedConversationId === conversationId ? conversation : undefined;
  const hasActiveTurn = currentConversation?.messages.some((message) => message.role === "assistant" &&
    (message.status === "queued" || message.status === "running")) ?? false;
  // 当前正在运行的轮次：订阅它的 SSE 正文，等它落库后由详情接管。
  const activeTurnId = currentConversation?.messages.find((message) =>
    message.role === "assistant" && message.status === "running" && message.turnId)?.turnId ?? undefined;

  const [changePaths, setChangePaths] = useState<string[]>([]);
  const [changeSha, setChangeSha] = useState("");
  /** 当前轮正在等待模型输出；null 表示已有内容/工具在执行/轮次结束。 */
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  /** 最近一次结构化进度快照；按轮次替换，轮次结束后清空。 */
  const [progress, setProgress] = useState<ConversationProgress | undefined>(undefined);
  const [deadline, setDeadline] = useState<Extract<ConversationStreamEvent, { type: "deadline" }>["deadline"] | undefined>(undefined);
  const [subagents, setSubagents] = useState<Array<Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"]>>([]);
  /**
   * 已落库的运行记录与本次 SSE 事件合并：刷新后卡片由详情恢复，重连期间以实时事件为准。
   * 同一 id 只保留一条，避免历史卡片与流式卡片重复。
   */
  const allSubagents = useMemo(() => {
    const byId = new Map<string, Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"]>();
    for (const run of conversation?.subagentRuns ?? []) {
      byId.set(run.id, {
        id: run.id,
        turnId: run.turnId,
        name: run.name,
        status: run.status,
        task: run.task.slice(0, 200),
        steps: run.steps,
        ...(run.result ? { result: run.result } : {}),
        ...(run.error ? { error: run.error } : {}),
        ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
      });
    }
    // 轮次结束后实时快照可能停在最后一次 running 增量；此时必须让落库终态胜出。
    if (hasActiveTurn) for (const item of subagents) byId.set(item.id, item);
    return [...byId.values()];
  }, [conversation?.subagentRuns, subagents, hasActiveTurn]);
  // 按轮次预分组：气泡循环里直接按 turnId 查表，避免对每条消息重复 filter 全部子代理。
  const subagentsByTurn = useMemo(() => {
    const byTurn = new Map<string, Array<Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"]>>();
    for (const item of allSubagents) {
      const list = byTurn.get(item.turnId) ?? [];
      list.push(item);
      byTurn.set(item.turnId, list);
    }
    return byTurn;
  }, [allSubagents]);
  useEffect(() => {
    let active = true;
    if (!selectedConversationId) {
      setChangePaths([]);
      setChangeSha("");
      return () => { active = false; };
    }
    fetchJson<{ paths: string[]; sha?: string }>(
      `/api/ops/conversations/${encodeURIComponent(selectedConversationId)}/changes`, copy,
    ).then((result) => {
      if (!active) return;
      // 路径列表内容不变时保留原数组引用，避免每次轮询都触发一次重渲染。
      const paths = result.paths ?? [];
      setChangePaths((current) => (
        current.length === paths.length && current.every((path, index) => path === paths[index]) ? current : paths
      ));
      const sha = result.sha ?? "";
      setChangeSha((current) => (current === sha ? current : sha));
    }).catch(() => {
      if (active) {
        setChangePaths([]);
        setChangeSha("");
      }
    });
    return () => { active = false; };
  }, [copy, selectedConversationId, refreshToken, pollToken]);

  // 活跃轮次期间轮询详情/变更/followups 作为 SSE 的兜底；后台标签页暂停，回前台补一次。
  useVisibilityGatedInterval(
    () => setPollToken((value) => value + 1),
    2_500,
    hasActiveTurn || pendingReplyConversations.has(selectedConversationId),
  );

  useEffect(() => {
    let active = true;
    void fetchJson<{ maxBytes: number; maxPerMessage: number; visionSupported: boolean }>("/api/ops/me/upload-limits", copy)
      .then((limits) => {
        if (!active) return;
        setUploadLimits({
          maxBytes: limits.maxBytes,
          maxPerMessage: limits.maxPerMessage,
          visionSupported: limits.visionSupported,
        });
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [copy]);

  // 「已送达」只短暂提示，避免长期占据界面；「等待模型处理」保留到送达为止。
  useEffect(() => {
    if (interjectNotice !== "delivered") return;
    const timer = window.setTimeout(() => setInterjectNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [interjectNotice]);

  const loadFollowUps = useCallback(async () => {
    if (!selectedConversationId) {
      followUpStateRef.current = null;
      setFollowUps([]);
      return;
    }
    try {
      const result = await fetchJson<{ items: ConversationFollowUp[] }>(
        `/api/ops/conversations/${encodeURIComponent(selectedConversationId)}/followups`, copy,
      );
      const items = result.items ?? [];
      const previous = followUpStateRef.current;
      followUpStateRef.current = { conversationId: selectedConversationId, count: items.length };
      setFollowUps(items);
      // 排队消息在后台被消费时没有活跃轮次的轮询，主动刷新详情才能发现新轮次。
      if (previous?.conversationId === selectedConversationId && previous.count !== items.length) {
        setPollToken((value) => value + 1);
      }
    } catch {
      setFollowUps([]);
    }
  }, [copy, selectedConversationId]);

  useEffect(() => {
    void loadFollowUps();
  }, [loadFollowUps, refreshToken, pollToken]);

  // followups 只在有活跃轮次/排队消息时需要轮询；空闲会话与后台标签页不再每 3s 拉取。
  useVisibilityGatedInterval(
    () => void loadFollowUps(),
    3_000,
    hasActiveTurn || pendingReplyConversations.has(selectedConversationId),
  );

  useEffect(() => {
    if (!selectedConversationId || !activeTurnId) {
      setStreamedReply(undefined);
      setWaitingSince(null);
      return;
    }
    const controller = new AbortController();
    let closed = false;
    let latestText = "";
    const segments: ConversationTimelineSegment[] = [];
    const execs = new Map<string, ExecDisplay>();
    let flushTimer: number | undefined;
    // 三类状态各自标记脏位：只有真正变化的部分才写回。工具执行期间没有新 token 时
    // 不再每 60ms 复制整张 exec Map 与 timeline 数组，也避免下游 scroll 副作用重跑。
    let textDirty = false;
    let timelineDirty = false;
    let execDirty = false;
    const flush = () => {
      flushTimer = undefined;
      if (closed) return;
      if (textDirty) {
        setStreamedReply({ turnId: activeTurnId, text: latestText });
        textDirty = false;
      }
      if (timelineDirty) {
        setTimelineByTurn((current) => ({ ...current, [activeTurnId]: [...segments] }));
        timelineDirty = false;
      }
      if (execDirty) {
        setExecsByTurn((current) => ({ ...current, [activeTurnId]: new Map(execs) }));
        execDirty = false;
      }
    };
    // 合并高频 token 事件：约 60ms 刷新一次，保持逐字观感的同时避免整段
    // Markdown 被每个 token 重新解析。
    const schedule = (dirty: { text?: boolean; timeline?: boolean; exec?: boolean }) => {
      if (dirty.text) textDirty = true;
      if (dirty.timeline) timelineDirty = true;
      if (dirty.exec) execDirty = true;
      if (flushTimer === undefined) flushTimer = window.setTimeout(flush, 60);
    };
    const updateLast = (kind: "thinking" | "text", text: string, durationMs?: number) => {
      updateLastSegment(segments, kind, text, durationMs);
    };
    const onThinking = (text: string, reset: boolean, durationMs?: number) => {
      if (reset) {
        // 新一轮模型输出：新增一条思考；工具事件会插在它后面。
        segments.push({
          kind: "thinking",
          key: `thinking-${segments.length}`,
          text,
          ...(durationMs !== undefined ? { durationMs } : {}),
        });
        setWaitingSince((current) => resolveWaitingSince(current, { type: "start" }, Date.now()));
      } else {
        updateLast("thinking", text, durationMs);
        if (text.trim()) setWaitingSince((current) => resolveWaitingSince(current, { type: "content" }, Date.now()));
      }
      schedule({ timeline: true });
    };
    const onContext = (notice: ConversationStreamContext) => {
      // 等待提示由底部的 ModelWaiting 展示；放进时间线会把连续的步骤切开。
      if (isTransientContextNotice(notice.id)) return;
      mergeContextNotice(segments, notice.id, notice.text, (key, text): ConversationTimelineSegment => ({ kind: "context", key, text }));
      schedule({ timeline: true });
    };
    const onTool = (tool: ConversationStreamTool) => {
      // 工具返回值与入参一样来自脱敏后的流事件；漏掉它会让工具行只有参数、看不到结果。
      const call = {
        name: tool.name,
        input: tool.input,
        status: tool.status,
        durationMs: tool.durationMs,
        ...(tool.output ? { output: tool.output } : {}),
      };
      if (!replaceToolCall(segments, tool.id, call)) {
        segments.push({ kind: "tool", key: `tool-${tool.id}`, id: tool.id, call });
      }
      // run_command 开始时先建终端条目，命令原文取自工具参数。
      if (tool.name === "run_command" && tool.status === "running" && !execs.has(tool.id)) {
        execs.set(tool.id, createExecDisplay(tool.id, commandFromToolInput(tool.input)));
      }
      // 工具执行中不算等待模型；工具结束后模型会被再次调用，重新进入等待。
      setWaitingSince((current) => resolveWaitingSince(
        current,
        { type: tool.status === "running" ? "toolRunning" : "toolSettled" },
        Date.now(),
      ));
      schedule({ timeline: true, exec: true });
    };
    const onExec = (delta: Extract<ConversationStreamEvent, { type: "exec" }>) => {
      const entry = execs.get(delta.execId) ?? createExecDisplay(delta.execId, "");
      execs.set(delta.execId, applyExecDelta(entry, delta));
      schedule({ exec: true });
    };
    setStreamedReply({ turnId: activeTurnId, text: "" });
    setWaitingSince(Date.now());
    void streamConversationTurn(
      selectedConversationId,
      activeTurnId,
      {
        onText: (text, reset) => {
          latestText = reset ? "" : text;
          // 工具调用之间的中间回复也算过程的一部分，按轮次单独成条。
          if (reset) {
            segments.push({ kind: "text", key: `text-${segments.length}`, text });
            setWaitingSince((current) => resolveWaitingSince(current, { type: "start" }, Date.now()));
          } else {
            updateLast("text", text);
            if (text.trim()) setWaitingSince((current) => resolveWaitingSince(current, { type: "content" }, Date.now()));
          }
          schedule({ text: true, timeline: true });
        },
        onThinking,
        onTool,
        onExec,
        onContext,
        onInterjection: (interjectionTurnId, status, text) => {
          setInterjectNotice(status);
          // 插话属于当前轮次：插进同一条过程时间线，而不是另起一条用户消息。
          // 必须 push 进本地 segments 并 schedule flush，否则后续 text/thinking/tool
          // 的 flush 会用不含插话的 segments 整体覆盖 timeline，让刚出现的插话气泡消失。
          const clean = text.trim();
          if (clean) {
            if (!segments.some((segment) => segment.kind === "interjection" && segment.text === clean)) {
              segments.push({
                kind: "interjection",
                key: `interjection-${segments.length}`,
                text: clean,
              });
              schedule({ timeline: true });
            }
          }
          setPollToken((value) => value + 1);
        },
        onScheduledTaskCard: (card) => {
          setScheduleCardsByTurn((current) => ({
            ...current,
            [activeTurnId]: [...(current[activeTurnId] ?? []), card],
          }));
          setPollToken((value) => value + 1);
        },
        onQueue: () => void loadFollowUps(),
        onProgress: (snapshot) => setProgress(snapshot),
        onDeadline: (snapshot) => setDeadline(snapshot),
        onSubagent: (item) => setSubagents((current) => {
          const index = current.findIndex((entry) => entry.id === item.id);
          if (index < 0) return [...current, item];
          const next = [...current];
          next[index] = item;
          return next;
        }),
        onDone: (status) => {
          if (flushTimer !== undefined) window.clearTimeout(flushTimer);
          flushTimer = undefined;
          setWaitingSince((current) => resolveWaitingSince(current, { type: "done" }, Date.now()));
          flush();
          setPollToken((value) => value + 1);
          setProgress(undefined);
          // 轮次已终态：删掉实时派生 map 中本轮条目，让历史段回落到落库的 process 快照，
          // 避免刷新后继续用可能缺字段（插话/上下文合并/尾部输出）的实时版本。
          setTimelineByTurn((current) => {
            const next = { ...current };
            delete next[activeTurnId];
            return next;
          });
          setExecsByTurn((current) => {
            const next = { ...current };
            delete next[activeTurnId];
            return next;
          });
          setScheduleCardsByTurn((current) => {
            const next = { ...current };
            delete next[activeTurnId];
            return next;
          });
          const userMessages = currentConversation?.messages ?? [];
          const assistantIndex = userMessages.findIndex((item) => item.turnId === activeTurnId);
          const request = assistantIndex > 0 ? userMessages[assistantIndex - 1]?.content ?? "" : "";
          const summary = (request || currentConversation?.title || activeTurnId).replace(/\s+/g, " ").slice(0, 80);
          notifyTurn({
            conversationId: selectedConversationId,
            turnId: activeTurnId,
            title: copy.notificationTitle,
            body: copy.notificationBodyTemplate
              .replace("{status}", copy.statuses[status] ?? status)
              .replace("{summary}", summary),
          });
        },
      },
      controller.signal,
    ).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      // 流断开只影响逐字效果：轮询仍在继续，下一轮详情会把状态收敛回来。
      console.warn("conversation stream stopped", errorMessage(cause));
      setPollToken((value) => value + 1);
    }).finally(() => {
      if (flushTimer !== undefined) window.clearTimeout(flushTimer);
      flushTimer = undefined;
      // 流断开后由轮询接管，不再显示「等待模型」。
      setWaitingSince(null);
    });
    return () => {
      closed = true;
      controller.abort();
      if (flushTimer !== undefined) window.clearTimeout(flushTimer);
    };
  }, [selectedConversationId, activeTurnId, loadFollowUps]);

  function selectProject(value: ProjectOption | undefined) {
    setProject(value);
    setError("");
    // 分支列表由 BranchPicker 自己加载；这里只把默认分支作为初始选中值。
    setSelectedBranch(value?.default_branch ?? "");
  }

  async function createConversation(message: string) {
    if (!message.trim()) return;
    if (!project || !selectedBranch) {
      setError(copy.chooseProject);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await fetch("/api/ops/conversations", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          targetBranch: selectedBranch,
          message,
          responseLanguage: locale === "zh-CN" ? "zh-CN" : "en",
          draftUploadIds: attachments.filter((item) => item.draft).map((item) => item.id),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (!result.ok) {
        throw new Error(copy.requestFailedTemplate
          .replace("{status}", String(result.status))
          .replace("{message}", (await result.text()).trim() || result.statusText));
      }
      const created = await result.json() as { conversationId: string };
      setDraftMessage("");
      setAttachments([]);
      setSelectedConversationId(created.conversationId);
      selectedConversationIdRef.current = created.conversationId;
      onConversationChange(created.conversationId);
      setShowCreate(false);
      setPollToken((value) => value + 1);
      onRefresh();
      setError("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  /**
   * 客户端只拦截「明显是二进制」的文件；.py/.ts/.html/.sh 等源码文件即使浏览器
   * 给出空 MIME 或 text/x-* 也应放行，最终按真实字节由服务端判定。
   */
  /** 附件卡片副标题：把 MIME 收敛成短类型名，不增加 i18n 键。 */
  function attachmentKind(mime: string, filename: string): string {
    if (mime.startsWith("image/")) return (mime.split("/")[1] ?? "image").toUpperCase();
    const extension = filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
    const known: Record<string, string> = {
      md: "Markdown", markdown: "Markdown", json: "JSON", jsonl: "JSON", csv: "CSV",
      html: "HTML", htm: "HTML", css: "CSS", js: "JavaScript", ts: "TypeScript",
      jsx: "JSX", tsx: "TSX", py: "Python", sh: "Shell", yaml: "YAML", yml: "YAML",
      toml: "TOML", xml: "XML", sql: "SQL", java: "Java", go: "Go", rs: "Rust",
    };
    return known[extension] ?? (mime.split("/")[1] ?? "Text").toUpperCase().slice(0, 12);
  }

  const supportedImageMime = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
  function isImageAttachment(file: File): boolean {
    return supportedImageMime.has(file.type.toLowerCase()) || /\.(png|jpe?g|gif|webp)$/i.test(file.name);
  }
  function isSupportedAttachment(file: File): boolean {
    const mime = file.type.toLowerCase();
    if (/^(audio|video)\//.test(mime) || ["application/pdf", "application/zip"].includes(mime)) return false;
    // 声明为图片但不属于四种支持格式时直接拒绝；服务端仍会按字节复核。
    if (mime.startsWith("image/") && !supportedImageMime.has(mime)) return false;
    return !/\.(bmp|avif|ico|svg|pdf|zip|tar|gz|xz|7z|rar|exe|dll|so|dylib|app|dmg|deb|rpm|apk|msi)$/i.test(file.name);
  }

  function uploadErrorToCopy(error: string): string {
    if (error.includes("exceeds") || error.includes("size limit") || error.includes("too large")) return copy.attachmentTooLarge;
    if (["unsupported", "UTF-8", "binary", "filename", "executable", "script", "image", "PDF", "archive"]
      .some((token) => error.toLowerCase().includes(token.toLowerCase()))) {
      return copy.attachmentUnsupported;
    }
    return error;
  }

  async function uploadFiles(files: readonly File[]) {
    if (files.length === 0 || (!showCreate && !currentConversation)) return;
    const room = uploadLimits.maxPerMessage - attachments.length;
    if (room <= 0) {
      setError(copy.attachmentLimit);
      return;
    }
    setUploadingAttachment(true);
    setError("");
    setUploadNotice("");
    try {
      for (const file of files.slice(0, room)) {
        // 客户端按文件类型预检；图片先压缩再上传，原图不进入请求体。
        const image = isImageAttachment(file);
        const limit = image ? 32 << 20 : uploadLimits.maxBytes;
        if (file.size === 0 || file.size > limit) throw new Error(copy.attachmentTooLarge);
        if (!isSupportedAttachment(file)) throw new Error(copy.attachmentUnsupported);
        const prepared = image
          ? await compressImageForUpload(file)
          : {
              data: await file.arrayBuffer(), mime: file.type || "text/plain",
              filename: file.name, originalBytes: file.size, width: 0, height: 0,
            };
        if (prepared.data.byteLength > imageUploadMaxBytes) throw new Error(copy.attachmentTooLarge);
        const declaredMime = prepared.mime;
        const query = new URLSearchParams({ filename: prepared.filename, mime: declaredMime });
        const path = showCreate
          ? `/api/ops/uploads/draft?${query.toString()}`
          : uploadUrl(currentConversation!.id, prepared.filename, declaredMime);
        const created = await sendBinary<PendingAttachment>(path, prepared.data, uploadContentType, copy);
        if (image && prepared.originalBytes > prepared.data.byteLength) {
          setUploadNotice(copy.attachmentImageCompressed
            .replace("{from}", formatBytes(prepared.originalBytes))
            .replace("{to}", formatBytes(prepared.data.byteLength)));
        }
        setAttachments((current) => [...current, {
          id: created.id, filename: created.filename, sizeBytes: created.sizeBytes, mime: created.mime,
          ...(showCreate ? { draft: true } : {}),
        }]);
      }
    } catch (cause) {
      setError(uploadErrorToCopy(errorMessage(cause)));
    } finally {
      setUploadingAttachment(false);
    }
  }

  async function removeAttachment(id: string) {
    const item = attachments.find((attachment) => attachment.id === id);
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
    // 上传失败/取消不应阻断用户；服务端残留由清理兜底。
    try {
      if (item?.draft) {
        await sendJson(`/api/ops/uploads/draft/${encodeURIComponent(id)}`, {}, copy, "DELETE");
      } else if (currentConversation) {
        await sendJson(`/api/ops/conversations/${encodeURIComponent(currentConversation.id)}/uploads/${encodeURIComponent(id)}`, {}, copy, "DELETE");
      }
    } catch {
      // 已本地移除，不再打扰用户。
    }
  }

  /**
   * 粘贴图片/文件直接作为附件；超长文本也做成附件，避免输入框 20000 字符上限静默截断。
   * 短文本走浏览器默认粘贴，不改变用户习惯。
   */
  function handleComposerPaste(event: ReactClipboardEvent<HTMLDivElement>) {
    const clipboard = event.clipboardData;
    const files = Array.from(clipboard.files);
    if (files.length > 0) {
      event.preventDefault();
      void uploadFiles(files);
      return;
    }
    const text = clipboard.getData("text/plain");
    if (!text) return;
    if (text.length <= 2_000 && text.split("\n").length <= 20) return;
    event.preventDefault();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    void uploadFiles([new File([text], `pasted-${stamp}.txt`, { type: "text/plain" })]);
  }

  function attachmentSource(item: { id: string; draft?: boolean }, kind: "image" | "content"): string {
    const suffix = kind === "image" ? "image" : "content";
    return item.draft
      ? `/api/ops/uploads/draft/${encodeURIComponent(item.id)}/${suffix}`
      : `/api/ops/conversations/${encodeURIComponent(selectedConversationId)}/uploads/${encodeURIComponent(item.id)}/${suffix}`;
  }

  function openAttachmentPreview(item: { id: string; filename: string; mime: string; draft?: boolean }) {
    setPreviewing(item);
    setPreviewError("");
    setPreviewText("");
    if (item.mime.startsWith("image/")) return;
    void fetchText(attachmentSource(item, "content"), copy)
      .then(setPreviewText)
      .catch((cause: unknown) => setPreviewError(errorMessage(cause)));
  }

  /**
   * 超时后原样重发那条消息。
   * 附件不随重试再绑一次：上一轮可能已经在服务端吃掉了这些上传，重绑只会拿到 409。
   */
  function retryStalledReply() {
    const stalled = stalledReply;
    if (!stalled) return;
    setStalledReply(null);
    if (stalled.conversationId !== selectedConversationIdRef.current) return;
    void sendReply(stalled.message);
  }

  async function sendReply(message: string, delivery?: "steer" | "queue" | "interrupt") {
    if (!currentConversation || !message.trim() || busy || replySubmitting.current || pendingReplyConversations.has(currentConversation.id)) return;
    const replyConversationId = currentConversation.id;
    replySubmitting.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await fetch(`/api/ops/conversations/${encodeURIComponent(replyConversationId)}/messages`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({
          message,
          responseLanguage: locale === "zh-CN" ? "zh-CN" : "en",
          ...(delivery ? { delivery } : {}),
          uploadIds: attachments.map((item) => item.id),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (result.status === 401) {
        handleUnauthorized(result, await result.clone().text());
        throw new Error(copy.authRequired);
      }
      if (!result.ok) {
        if (result.status === 409) {
          const body = await result.json() as { error?: unknown };
          if (body.error === "conversation already has an active turn") {
            throw new Error(copy.conversationTurnActive);
          }
          if (body.error === "conversation turn is not running") {
            throw new Error(copy.interruptUnavailable);
          }
          if (typeof body.error === "string" && (
            body.error.includes("uploads can only be attached") || body.error.includes("wait for the current turn")
          )) {
            throw new Error(copy.attachmentTurnActive);
          }
          throw new Error(copy.targetChanged);
        }
        throw new Error(copy.requestFailedTemplate
          .replace("{status}", String(result.status))
          .replace("{message}", (await result.text()).trim() || result.statusText));
      }
      const queued = await result.json() as { turnId: string; delivery?: "steer" | "queued" | "queue" };
      // 附件已随消息绑定到本轮，输入框上的待发列表清空（失败时保留，用户可重试）。
      if (selectedConversationIdRef.current === replyConversationId) {
        setAttachments([]);
        // 发送等价于「回到现场」：即使之前在上翻历史，也跟随自己刚发的消息。
        pinnedToBottom.current = true;
        forceScrollToLatest.current = true;
        setShowScrollBottom(false);
        scrollTranscriptToBottom();
      }
      if (queued.delivery === "steer") {
        // 插话复用正在运行的轮次：没有新的 turnId，也不能进入 pendingReplyTurns。
        if (selectedConversationIdRef.current === replyConversationId) setDraftMessage("");
        setPollToken((value) => value + 1);
        onRefresh();
        return;
      }
      if (queued.delivery === "queue") {
        if (selectedConversationIdRef.current === replyConversationId) setDraftMessage("");
        void loadFollowUps();
        onRefresh();
        return;
      }
      pendingReplyTurns.current.set(replyConversationId, {
        turnId: queued.turnId,
        since: Date.now(),
        message,
      });
      setPendingReplyConversations((current) => new Set(current).add(replyConversationId));
      setStalledReply(null);
      if (selectedConversationIdRef.current === replyConversationId) setDraftMessage("");
      setPollToken((value) => value + 1);
      onRefresh();
    } catch (cause) {
      if (selectedConversationIdRef.current === replyConversationId) setError(errorMessage(cause));
    } finally {
      replySubmitting.current = false;
      setBusy(false);
    }
  }

  async function downloadChangesPatch(conversationId: string, sha: string) {
    if (!sha) return;
    try {
      const result = await fetchJson<{ patch: string; truncated: boolean }>(
        `/api/ops/conversations/${encodeURIComponent(conversationId)}/git/commit/${encodeURIComponent(sha)}/patch`,
        copy,
      );
      const blob = new Blob([result.patch], { type: "text/x-patch;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${sha.slice(0, 8)}.patch`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function confirmDiscardChanges() {
    const conversationId = selectedConversationId;
    const paths = changePaths;
    modal.confirm({
      title: copy.discardChangesConfirmTitle,
      content: (
        <div>
          <Typography.Paragraph>{copy.discardChangesConfirmDescription}</Typography.Paragraph>
          <ul className="conversation-discard-changes-list">
            {paths.slice(0, 5).map((path) => <li key={path}><code>{path}</code></li>)}
          </ul>
          {paths.length > 5 ? (
            <Typography.Text type="secondary">
              {copy.discardChangesConfirmMore.replace("{count}", String(paths.length - 5))}
            </Typography.Text>
          ) : null}
          {changeSha ? (
            <Button
              type="link"
              size="small"
              className="conversation-discard-download"
              onClick={() => void downloadChangesPatch(conversationId, changeSha)}
            >
              {copy.discardChangesDownloadPatch}
            </Button>
          ) : null}
        </div>
      ),
      okType: "danger",
      okText: copy.conversationDiscardChanges,
      onOk: async () => {
        // 弹框打开期间用户可能切到别的对话，此时不要误删其它对话的改动。
        if (selectedConversationIdRef.current !== conversationId) return;
        setError("");
        try {
          await sendJson(
            `/api/ops/conversations/${encodeURIComponent(conversationId)}/changes`,
            {}, copy, "DELETE",
          );
          setChangePaths([]);
          setPollToken((value) => value + 1);
        } catch (cause) {
          setError(errorMessage(cause));
        }
      },
    });
  }

  function submitMessage(message: string, delivery?: "steer" | "queue" | "interrupt") {
    if (message.trim()) {
      // 发送是用户手势：首次发送时顺带申请通知权限，之后由侧边栏按钮控制开关。
      void requestNotifications().catch(() => undefined);
      const next = appendInputHistory(inputHistory, message);
      setInputHistory(next);
      writeInputHistory(window.localStorage, historyKey, next);
    }
    setHistoryIndex(-1);
    draftBeforeHistory.current = "";
    if (showCreate) void createConversation(message);
    else void sendReply(message, delivery);
  }

  /** 上下键浏览历史输入；只在光标位于首行/末行时接管，保留多行编辑。 */
  function handleComposerKeyDown(event: ReactKeyboardEvent) {
    // 技能补全打开时优先接管键盘；不改草稿，避免列表因过滤变化而跳动。
    if (commandSuggestions.length > 0) {
      const count = commandSuggestions.length;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setCommandIndex((current) => (current + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
        return false;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const selected = commandSuggestions[commandIndex] ?? commandSuggestions[0];
        if (selected) {
          setDraftMessage(`/${selected.command} `);
          setCommandIndex(0);
          composerRef.current?.focus();
        }
        return false;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDraftMessage("");
        setCommandIndex(0);
        return false;
      }
    }
    // 自定义底栏移除了 Sender 内置 SendButton，SDK 的 submitDisabled 不会更新；
    // 普通 Enter 在这里直接提交，返回 false 阻止内部重复触发。
    if (
      event.key === "Enter" && !event.shiftKey && !event.altKey &&
      !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing
    ) {
      const message = draftMessage.trim();
      if (message && !busy) {
        event.preventDefault();
        void submitMessage(message);
        return false;
      }
    }
    // Cmd/Ctrl + Enter 直接加入队列；返回 false 阻止 Sender 内部按 Enter 发送。
    if (
      event.key === "Enter" && (event.metaKey || event.ctrlKey) &&
      !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      const queued = draftMessage.trim();
      if (queued) void submitMessage(queued, "queue");
      return false;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.target as HTMLTextAreaElement | HTMLInputElement;
    const value = typeof target.value === "string" ? target.value : "";
    const cursor = target.selectionStart ?? value.length;
    if (event.key === "ArrowUp") {
      if (!inputHistory.length) return;
      const firstBreak = value.indexOf("\n");
      if (firstBreak >= 0 && cursor > firstBreak) return;
      if (historyIndex < 0) draftBeforeHistory.current = draftMessage;
      const next = Math.min(historyIndex + 1, inputHistory.length - 1);
      historyNavigation.current = true;
      setHistoryIndex(next);
      setDraftMessage(inputHistory[next] ?? "");
      return false;
    }
    if (!inputHistory.length || historyIndex < 0) return;
    const lastBreak = value.lastIndexOf("\n");
    if (lastBreak >= 0 && cursor < lastBreak + 1) return;
    historyNavigation.current = true;
    if (historyIndex === 0) {
      setHistoryIndex(-1);
      setDraftMessage(draftBeforeHistory.current);
    } else {
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setDraftMessage(inputHistory[next] ?? "");
    }
    return false;
  }

  // 快捷提示词按类型分组：外层是分类卡片，Prompts 会把 children 渲染成纵向子列表。
  const promptGroups = welcomePromptGroups(copy);
  const groupIcons = {
    understand: <BookIcon />,
    locate: <SearchIcon />,
    improve: <WrenchIcon />,
    onboard: <RocketIcon />,
  };
  const suggestionItems: PromptsItemType[] = promptGroups.map((group) => ({
    key: group.key,
    label: (
      <span className="conversation-prompt-group-label">
        {groupIcons[group.key]}
        {group.label}
      </span>
    ),
    children: group.prompts.map((prompt) => ({ key: prompt.key, label: prompt.label })),
  }));
  const applyPrompt = (key: string) => {
    const text = welcomePromptText(promptGroups, key);
    if (text) {
      setDraftMessage(text.slice(0, 20_000));
      composerRef.current?.focus();
    }
  };
  const applySuggestion = (text: string) => {
    setDraftMessage(text.slice(0, 20_000));
    composerRef.current?.focus();
  };
  // 以下回调在每次渲染重新创建；包一层 ref 转发，让传给 memo 气泡的引用保持稳定，
  // 否则 MessageContent 的浅比较每次渲染都失效，拆分出的历史子树仍会被强制重渲。
  const previewAttachmentRef = useRef(openAttachmentPreview);
  previewAttachmentRef.current = openAttachmentPreview;
  const suggestionRef = useRef(applySuggestion);
  suggestionRef.current = applySuggestion;
  const subagentSteerRef = useRef(steerSubagent);
  subagentSteerRef.current = steerSubagent;
  const subagentCancelRef = useRef(cancelSubagent);
  subagentCancelRef.current = cancelSubagent;
  const stableOnPreviewAttachment = useCallback((item: { id: string; filename: string; mime: string; draft?: boolean }) => {
    previewAttachmentRef.current(item);
  }, []);
  const stableOnSuggestion = useCallback((text: string) => suggestionRef.current(text), []);
  const stableOnSubagentSteer = useCallback((runId: string, text: string) => subagentSteerRef.current(runId, text), []);
  const stableOnSubagentCancel = useCallback((runId: string) => subagentCancelRef.current(runId), []);
  const checkpointChanged = useCallback(() => {
    setPollToken((value) => value + 1);
    onRefresh();
  }, [onRefresh]);
  // 输入 "/" 或 "/abc" 且尚未输入空格时展示技能补全；普通路径文本不会被误判。
  const commandQuery = /^\/(?:skill:)?(?:me:)?[a-z-]*$/.test(draftMessage)
    ? draftMessage.replace(/^\/(?:skill:)?(?:me:)?/, "").toLowerCase()
    : null;
  const commandSuggestions = commandQuery === null
    ? []
    : skills
      .filter((skill) => skill.name.startsWith(commandQuery))
      .slice(0, 50)
      .map((skill) => {
        const hint = skill.argumentHint ? ` ${skill.argumentHint}` : "";
        const text = `${skill.description}${hint}`;
        return {
          command: skill.commandName ?? skill.name,
          description: text.length > 90 ? `${text.slice(0, 90)}…` : text,
          fullDescription: skill.description,
        };
      });
  // 过滤条件变化时回到第一项；选中项超出可视区时只在菜单内部滚动。
  useEffect(() => { setCommandIndex(0); }, [commandQuery]);
  useEffect(() => {
    const list = commandMenuRef.current;
    const item = list?.querySelector<HTMLElement>(".conversation-command-suggestion.is-selected");
    if (!list || !item) return;
    const top = item.offsetTop - list.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + item.offsetHeight - list.clientHeight;
    }
  }, [commandIndex, commandSuggestions.length]);
  const isTurnActive = hasActiveTurn || pendingReplyConversations.has(selectedConversationId);

  async function cancelActiveTurn() {
    const turnId = activeTurnId ?? pendingReplyTurns.current.get(selectedConversationId)?.turnId;
    if (!turnId || !currentConversation) {
      setError(copy.cancelTurnUnavailable);
      return;
    }
    setCancelling(true);
    setError("");
    try {
      await sendJson(
        `/api/ops/conversations/${encodeURIComponent(currentConversation.id)}/turns/${encodeURIComponent(turnId)}/cancel`,
        {}, copy, "POST",
      );
      pendingReplyTurns.current.delete(currentConversation.id);
      setPendingReplyConversations((current) => {
        const next = new Set(current);
        next.delete(currentConversation.id);
        return next;
      });
      setPollToken((value) => value + 1);
      onRefresh();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setCancelling(false);
    }
  }

  /** 子代理干预始终绑定当前活跃轮次；轮次刚结束时服务端返回 409，由卡片提示刷新。 */
  function subagentApi(runId: string, action: "steer" | "cancel"): string {
    const turnId = activeTurnId ?? pendingReplyTurns.current.get(selectedConversationId)?.turnId;
    if (!turnId || !currentConversation) throw new Error(copy.cancelTurnUnavailable);
    return `/api/ops/conversations/${encodeURIComponent(currentConversation.id)}/turns/${encodeURIComponent(turnId)}/subagents/${encodeURIComponent(runId)}/${action}`;
  }

  async function steerSubagent(runId: string, text: string): Promise<"steered" | "buffered"> {
    const result = await sendJson<{ delivery?: string }>(subagentApi(runId, "steer"), { text }, copy, "POST");
    return result.delivery === "buffered" ? "buffered" : "steered";
  }

  async function cancelSubagent(runId: string) {
    await sendJson(subagentApi(runId, "cancel"), {}, copy, "POST");
  }

  async function changeFollowUp(itemId: string, action: "remove" | "up" | "down") {
    setError("");
    try {
      const base = `/api/ops/conversations/${encodeURIComponent(selectedConversationId)}/followups/${encodeURIComponent(itemId)}`;
      if (action === "remove") await sendJson(base, {}, copy, "DELETE");
      else await sendJson(`${base}/move`, { direction: action }, copy, "POST");
      void loadFollowUps();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  // 输入框在任何时候都可编辑（繁忙时除外），只有发送按钮要求仓库/分支与内容齐备。

  function toggleFilesPanel() {
    const panel = filesPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand();
    else panel.collapse();
  }

  function handleLayoutChanged(layout: Layout, meta: { requestedLayout?: Layout }) {
    savePanelLayout(meta.requestedLayout ?? layout);
    setFilesCollapsed((layout[filesPanelId] ?? 0) === 0);
  }

  // 历史轮次的时间线只依赖落库数据：流式刷新 / 轮询 tick 不会重算，只有详情变化才重建。
  const baseTranscript = useMemo(() => (currentConversation?.messages ?? []).filter((message) => message.kind !== "interjection"), [currentConversation?.messages]);

  /**
   * 长会话只挂载最近若干条消息：历史越长，DOM 节点、布局与绘制成本越高，
   * 而用户极少回看几十轮之前的内容。更早的消息通过顶部按钮按需展开。
   */
  const [visibleMessageCount, setVisibleMessageCount] = useState(transcriptWindowSize);
  useEffect(() => {
    setVisibleMessageCount(transcriptWindowSize);
  }, [selectedConversationId]);
  /** 当前挂载窗口的起始下标（含）；大于 0 时顶部显示「加载更早消息」。 */
  const visibleFrom = transcriptWindowStart(baseTranscript, visibleMessageCount);
  const visibleMessages = useMemo(() => baseTranscript.slice(visibleFrom), [baseTranscript, visibleFrom]);

  // 历史段通过 ref 读取实时 SSE map：正在流式的轮次其历史分组会被 streamingBubbleItems
  // 原位替换，所以历史段无需在每次 60ms flush 时跟着换引用重算。
  // ref 始终指向最新 map，但历史 useMemo 的依赖里不含它们，流式期间保持引用稳定。
  const timelineByTurnRef = useRef(timelineByTurn);
  timelineByTurnRef.current = timelineByTurn;
  const execsByTurnRef = useRef(execsByTurn);
  execsByTurnRef.current = execsByTurn;
  const scheduleCardsByTurnRef = useRef(scheduleCardsByTurn);
  scheduleCardsByTurnRef.current = scheduleCardsByTurn;

  /** 把一条消息的过程快照还原为时间线段（历史轮次复用，流式轮次只在落库后用到）。 */
  function persistedTimelineFor(message: ConversationMessage): ConversationTimelineSegment[] {
    // 刷新后用落库的过程快照还原每次思考、中间回复与工具调用；旧数据回退到工具摘要。
    const persistedSegments: ConversationTimelineSegment[] = [];
    if (message.process.length) {
      // 旧轮次的过程快照没有 output，按工具顺序回退到轨迹摘要里的输出。
      let toolIndex = 0;
      message.process.forEach((entry, index) => {
        if (entry.kind === "tool") {
          const fallbackOutput = message.toolCalls[toolIndex++]?.output;
          persistedSegments.push({
            kind: "tool",
            key: `persisted-${index}`,
            id: entry.id ?? `persisted-${index}`,
            call: {
              name: entry.name,
              input: entry.input,
              status: entry.status,
              durationMs: entry.durationMs,
              ...(entry.output ?? fallbackOutput ? { output: entry.output ?? fallbackOutput } : {}),
            },
          });
        } else if (entry.kind === "context") {
          // 历史轮次里旧的等待提示同样过滤，刷新后也不会切开时间线。
          if (isTransientContextNotice(entry.id)) return;
          mergeContextNotice(persistedSegments, entry.id, entry.text, (key, text): ConversationTimelineSegment => ({ kind: "context", key, text }));
        } else if (entry.kind === "scheduleCard") {
          // 卡片单独渲染在过程块之外，这里不重复放进时间线。
        } else if (entry.kind === "thinking") {
          persistedSegments.push({
            kind: "thinking",
            key: `persisted-${index}`,
            text: entry.text,
            ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
          });
        } else {
          persistedSegments.push({ kind: entry.kind, key: `persisted-${index}`, text: entry.text });
        }
      });
    } else {
      message.toolCalls.forEach((call, index) => persistedSegments.push({
        kind: "tool",
        key: `legacy-${index}`,
        id: `legacy-${index}`,
        call,
      }));
    }
    return persistedSegments;
  }

  /** 去掉空白段与已在气泡正文里展示的重复回答；历史轮次只在详情变化时重算。 */
  function filterTimeline(segments: readonly ConversationTimelineSegment[], message: ConversationMessage): ConversationTimelineSegment[] {
    return segments.filter((segment) => {
      if (segment.kind === "tool") return true;
      if (!segment.text.trim()) return false;
      // 最终回答已在助手气泡里展示，平铺时间线里不再重复；中间回复照常保留。
      if (segment.kind !== "text") return true;
      const answer = normalizeAssistantText(message.content ?? "");
      return !(answer && normalizeAssistantText(segment.text) === answer);
    });
  }

  /** 实时事件与刷新后的过程快照可能同时存在，按内容去重。 */
  function scheduledCardsFor(message: ConversationMessage): { cards: ScheduledTaskCard[]; cardKeys: string[] } {
    const cards: ScheduledTaskCard[] = [];
    const cardKeys: string[] = [];
    const seenCards = new Set<string>();
    const rawCards = [
      ...(message.turnId ? scheduleCardsByTurnRef.current[message.turnId] ?? [] : []),
      ...message.process.flatMap((entry) => entry.kind === "scheduleCard" ? [entry.card] : []),
    ];
    for (const card of rawCards) {
      const key = JSON.stringify(card);
      if (seenCards.has(key)) continue;
      seenCards.add(key);
      cards.push(card);
      cardKeys.push(key);
    }
    return { cards, cardKeys };
  }

  /**
   * 历史气泡按消息分组：一个分组对应一条消息（含它的检查点分隔项）。
   * 分组是为了让流式轮次能原位替换自己那组，不再靠偏移估算切片。
   * 只依赖挂载窗口与交互状态，流式 60ms 刷新完全不参与。
   */
  const historyItemGroups: BubbleItemType[][] = useMemo(() => visibleMessages.map((message, index) => {
    // 窗口第一条消息的上一轮可能在窗口之外，仍要从完整记录里取，检查点才对得上。
    const previousTurnId = baseTranscript[visibleFrom + index - 1]?.turnId ?? undefined;
    const persisted = persistedTimelineFor(message);
    // 历史段读 ref 里的实时 map（正在流式的轮次其历史副本会被丢弃）；依赖不含 map 本身。
    const timeline = filterTimeline(
      message.turnId ? timelineByTurnRef.current[message.turnId] ?? persisted : persisted,
      message,
    );
    // 已结束轮次从落库输出回放 exec；运行中轮次走流式分支。
    const execs = replayExecsFromProcess(message.process);
    const { cards, cardKeys } = scheduledCardsFor(message);
    return buildMessageBubble({
      message,
      previousTurnId,
      conversationId: selectedConversationId,
      timeline,
      execs,
      cards,
      cardKeys,
      streaming: false,
      sticky: stickyQuestion && message.role === "user" && message.id === activeTurnNavId,
      lastMessage: message.id === baseTranscript[baseTranscript.length - 1]?.id,
      copy,
      locale,
      onConversationChange,
      onCheckpointChanged: checkpointChanged,
      onPreviewAttachment: stableOnPreviewAttachment,
      onSuggestion: stableOnSuggestion,
    });
  // 历史段只关心落库数据；SSE 派生 map 通过 ref 读取，不进依赖，流式 60ms 刷新不触发重建。
  // 依赖里不含 refreshToken / 实时 map：轮询 token 与流式刷新不应重建整段历史。
  // 检查点自身按可见性轮询刷新，见 ConversationCheckpointMarker。
  }), [visibleMessages, baseTranscript, visibleFrom, selectedConversationId, stickyQuestion, activeTurnNavId, copy, locale, onConversationChange, checkpointChanged, stableOnPreviewAttachment, stableOnSuggestion]);

  /** 展平后的历史段：没有实时正文时直接交给 Bubble.List。 */
  const historyBubbleItems: BubbleItemType[] = useMemo(() => historyItemGroups.flat(), [historyItemGroups]);

  /** 正在流式输出的气泡：60ms 刷新只重建这一条，历史段保持引用稳定。 */
  const streamingBubbleItems: BubbleItemType[] = useMemo(() => {
    const turnId = streamedReply?.turnId;
    if (!turnId) return [];
    const index = visibleMessages.findIndex((message) => message.role === "assistant"
      && message.status === "running"
      && message.turnId === turnId);
    if (index < 0) return [];
    const message = visibleMessages[index];
    const streamed: ConversationMessage = { ...message, content: streamedReply.text };
    // 实时事件优先；落库后由历史段接管，这里只为运行中阶段服务。
    const streamedSegments = message.turnId ? timelineByTurn[message.turnId] ?? [] : [];
    const timeline = filterTimeline(
      streamedSegments.length ? streamedSegments : persistedTimelineFor(message),
      streamed,
    );
    // 运行中展示实时 exec 流；已结束则从落库输出回放，刷新后终端仍在。
    const execs = message.turnId ? execsByTurn[message.turnId] : undefined;
    const { cards, cardKeys } = scheduledCardsFor(message);
    return buildMessageBubble({
      message: streamed,
      previousTurnId: baseTranscript[visibleFrom + index - 1]?.turnId ?? undefined,
      conversationId: selectedConversationId,
      timeline,
      execs,
      cards,
      cardKeys,
      streaming: true,
      sticky: false,
      lastMessage: true,
      copy,
      locale,
      waitingSince: waitingSince ?? undefined,
      progress,
      deadline,
      subagents: message.turnId ? subagentsByTurn.get(message.turnId) : undefined,
      onConversationChange,
      onCheckpointChanged: checkpointChanged,
      onPreviewAttachment: stableOnPreviewAttachment,
      onSuggestion: stableOnSuggestion,
      onSubagentSteer: stableOnSubagentSteer,
      onSubagentCancel: stableOnSubagentCancel,
    });
  }, [streamedReply, visibleMessages, baseTranscript, visibleFrom, timelineByTurn, execsByTurn, scheduleCardsByTurn, selectedConversationId, stickyQuestion, activeTurnNavId, copy, locale, waitingSince, progress, deadline, subagentsByTurn, onConversationChange, checkpointChanged, stableOnPreviewAttachment, stableOnSuggestion, stableOnSubagentSteer, stableOnSubagentCancel]);

  const bubbleItems: BubbleItemType[] = useMemo(() => {
    const turnId = streamedReply?.turnId;
    // 还没收到首个 token、已落库或轮次不在挂载窗口内时，只用历史段。
    if (!turnId || streamingBubbleItems.length === 0) return historyBubbleItems;
    // 单次遍历原位替换：正在流式的轮次只保留实时气泡，顺序天然正确。
    // 不再按「用户消息 2 项、助手消息 1 项」估算偏移再切片——那条路径会让同一个
    // 轮次出现历史与实时两份气泡，并且两处 React key 相同。
    let placed = false;
    const items = historyItemGroups.flatMap((group, index) => {
      const message = visibleMessages[index];
      if (message?.role !== "assistant" || message.turnId !== turnId) return group;
      placed = true;
      return streamingBubbleItems;
    });
    // 流式轮次落到挂载窗口之外（长会话只挂载尾部时不该发生）：补在末尾而不是丢掉。
    return placed ? items : [...items, ...streamingBubbleItems];
  }, [historyItemGroups, historyBubbleItems, streamingBubbleItems, visibleMessages, streamedReply?.turnId]);

  const turnNavItems = useMemo(() => {
    let userTurnNumber = 0;
    return baseTranscript.flatMap((message) => {
      if (message.role !== "user") return [];
      userTurnNumber += 1;
      return [{
        id: message.id,
        index: userTurnNumber,
        summary: message.content.trim().replace(/\s+/g, " ").slice(0, 120) || copy.none,
        createdAt: message.createdAt,
      }];
    });
  }, [baseTranscript, copy]);

  // 缓存每轮的用户气泡锚点节点，避免滚动时每帧对每个轮次做 querySelector。
  // 首次渲染时 pane 可能尚未挂载，故缓存构建放在测量回调里按需进行：
  // turnNavItems 变化或缓存尚未绑定 pane 时重建，流式期间 turnNavItems 引用稳定则复用。
  const turnNodeCacheRef = useRef<{
    items: typeof turnNavItems;
    pane: HTMLElement | null;
    nodes: Map<string, HTMLElement>;
    /** 窗口起点：展开更早消息后需要重建缓存，否则新挂载的轮次找不到锚点。 */
    from: number;
  } | undefined>(undefined);
  const ensureTurnNodeCache = useCallback((pane: HTMLElement) => {
    const cache = turnNodeCacheRef.current;
    if (cache && cache.items === turnNavItems && cache.pane === pane && cache.from === visibleFrom) return cache.nodes;
    const nodes = new Map<string, HTMLElement>();
    for (const item of turnNavItems) {
      const element = pane.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(item.id)}"]`);
      if (element) nodes.set(item.id, element);
    }
    turnNodeCacheRef.current = { items: turnNavItems, pane, nodes, from: visibleFrom };
    return nodes;
  }, [turnNavItems, visibleFrom]);

  // 滚动事件用 rAF 节流：每帧最多测量一次，从缓存节点批量读取，避免长会话滚动时每帧 O(turns) 次 querySelector。
  const scrollRafRef = useRef<number | null>(null);
  const measureTranscriptScroll = useCallback(() => {
    scrollRafRef.current = null;
    const pane = transcriptPaneRef.current;
    if (!pane) return;
    const distance = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
    // 「离开底部」只由向上滚动判定：内容变高（晚到的图片、代码块）与程序化贴底都会
    // 让「距底距离」突然变大，拿它当唯一依据会把跟随关掉，页面就停在离底几十像素处。
    // 内容变矮（收起工具输出）时浏览器会把 scrollTop 往前 clamp，那不是用户上翻。
    const shrank = pane.scrollHeight < lastScrollHeightRef.current - 2;
    if (!shrank && pane.scrollTop < lastScrollTopRef.current - 2) pinnedToBottom.current = false;
    else if (distance < 72) pinnedToBottom.current = true;
    lastScrollTopRef.current = pane.scrollTop;
    lastScrollHeightRef.current = pane.scrollHeight;
    setShowScrollBottom((current) => {
      const next = distance > 160;
      return current === next ? current : next;
    });
    const nodes = ensureTurnNodeCache(pane);
    const paneTop = pane.getBoundingClientRect().top;
    // 窗口外的轮次没有锚点节点；默认高亮当前窗口里的第一轮，避免指向未挂载的轮次。
    let active = visibleMessages.find((message) => message.role === "user")?.id ?? turnNavItems[0]?.id ?? "";
    // 从缓存节点读取（批量读、无写穿插，每帧仅一次布局）；不再每轮 querySelector。
    for (const item of turnNavItems) {
      const element = nodes.get(item.id);
      if (element && element.getBoundingClientRect().top - paneTop <= 80) active = item.id;
    }
    setActiveTurnNavId((current) => (current === active ? current : active));
  }, [turnNavItems, visibleMessages, ensureTurnNodeCache]);
  const handleTranscriptScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(measureTranscriptScroll);
  }, [measureTranscriptScroll]);
  useEffect(() => () => {
    if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
  }, []);

  /** 已请求滚动到窗口外的轮次；等窗口展开、气泡挂载后再执行。 */
  const pendingTurnScrollRef = useRef<string | null>(null);

  function scrollToTurn(turnId: string) {
    const pane = transcriptPaneRef.current;
    if (!pane) return;
    const target = pane.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"]`);
    if (!target) {
      // 目标轮次还没挂载：先把窗口扩到能包含它，渲染完成后再滚。
      const index = baseTranscript.findIndex((message) => message.id === turnId);
      if (index < 0) return;
      pendingTurnScrollRef.current = turnId;
      setVisibleMessageCount(Math.max(visibleMessageCount, baseTranscript.length - index));
      return;
    }
    const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 12;
    pane.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    pinnedToBottom.current = false;
    setShowScrollBottom(true);
    setActiveTurnNavId(turnId);
  }

  // 窗口展开后再滚动到目标轮次：新气泡已挂载，测量到的位置才真实。
  useEffect(() => {
    const turnId = pendingTurnScrollRef.current;
    if (!turnId) return;
    const pane = transcriptPaneRef.current;
    const target = pane?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"]`);
    if (!pane || !target) return;
    pendingTurnScrollRef.current = null;
    const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 12;
    pane.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    pinnedToBottom.current = false;
    setShowScrollBottom(true);
    setActiveTurnNavId(turnId);
  }, [visibleFrom, visibleMessages]);

  function scrollTranscriptToBottom() {
    const pane = transcriptPaneRef.current;
    if (!pane) return;
    pane.scrollTo({ top: pane.scrollHeight, behavior: "smooth" });
    pinnedToBottom.current = true;
    // 平滑滚动期间的位移由滚动事件逐帧更新基准，这里只把当前值对齐。
    lastScrollTopRef.current = pane.scrollTop;
    lastScrollHeightRef.current = pane.scrollHeight;
    setShowScrollBottom(false);
  }

  useEffect(() => {
    if (!turnNavItems.length) {
      setActiveTurnNavId("");
      return;
    }
    // 初次进入或新消息到达时先高亮最新一轮，滚动后由 handleTranscriptScroll 修正。
    setActiveTurnNavId(turnNavItems[turnNavItems.length - 1]?.id ?? "");
  }, [turnNavItems.length]);

  // Bubble.List 关闭内置滚动后由整个对话窗格统一滚动：新消息/新 token 到达时只有
  // 用户还在底部附近才跟随，向上翻阅历史不会被强行拉回。
  // 切换工作区标签或切换对话时，无论之前是否在上翻历史，都回到最新一条消息。
  // 这个 effect 不依赖 transcript 节点：切到其它标签时它会被卸载，仍要记下导航变化。
  useEffect(() => {
    // 欢迎页从顶部阅读：分组提示词比旧版更高，自动滚到底会藏掉标题和仓库选择器。
    if (showCreate) return;
    const switched = lastTranscriptNav.current.conversationId !== selectedConversationId
      || lastTranscriptNav.current.tab !== detailTab;
    if (!switched) return;
    lastTranscriptNav.current = { conversationId: selectedConversationId, tab: detailTab };
    pinnedToBottom.current = true;
    // 新会话的方向基准从头算，避免旧会话的滚动位置让下一帧测量误判成上翻。
    lastScrollTopRef.current = 0;
    lastScrollHeightRef.current = 0;
    forceScrollToLatest.current = true;
    setShowScrollBottom(false);
  }, [showCreate, selectedConversationId, detailTab]);

  useEffect(() => {
    if (showCreate) return;
    const pane = transcriptPaneRef.current;
    // 切到其它标签时 pane 被卸载，标记留到它重新挂载后再消费。
    if (!pane) return;
    // 只在 Chat 标签真正挂载时消费：切走的那一帧旧 pane 可能还在，提前消费会丢掉标记。
    if (forceScrollToLatest.current && detailTab === "chat") {
      forceScrollToLatest.current = false;
      pinTranscriptToBottom(pane);
      setShowScrollBottom(false);
      return;
    }
    if (!pinnedToBottom.current) return;
    pinTranscriptToBottom(pane);
  // 消息总数变化才需要重新判断是否滚底；baseTranscript 引用稳定，流式刷新不触发。
  }, [showCreate, selectedConversationId, detailTab, baseTranscript.length, streamedReply?.text, timelineByTurn, execsByTurn, pinTranscriptToBottom]);

  /**
   * 内容高度晚到时重新贴底：图片、代码高亮 CSS、字体与 Markdown 布局都在首帧之后才定高，
   * 一次性的 scrollTop 赋值会停在离底部几十像素的位置。
   * 只观察滚动容器的内容层，用户已经上翻（pinnedToBottom 为 false）时不打扰阅读。
   */
  useEffect(() => {
    const pane = transcriptPaneNode;
    if (showCreate || !pane || typeof ResizeObserver === "undefined") return;
    let observer: ResizeObserver | undefined;
    const pinToBottom = () => {
      if (!pinnedToBottom.current) return;
      // 直接赋值而不是平滑滚动：晚到的内容会让动画一直追不上。
      if (pane.scrollTop + pane.clientHeight < pane.scrollHeight) pinTranscriptToBottom(pane);
    };
    const observeContent = () => {
      observer?.disconnect();
      observer = new ResizeObserver(pinToBottom);
      // 窗格自身尺寸变化（窗口缩放、侧栏收起）也要重新贴底。
      observer.observe(pane);
      for (const child of Array.from(pane.children)) observer.observe(child);
    };
    observeContent();
    // 系统提示与气泡列表会随数据增删，重新绑定观察目标。
    const childList = new MutationObserver(observeContent);
    childList.observe(pane, { childList: true });
    // 首屏排版要等字体、代码高亮与气泡挂载完成，后台标签页不派发 ResizeObserver，
    // 所以再在后续几拍里补齐贴底（定时器在后台页依然会跑）。
    const settle = [0, 120, 400].map((delay) => window.setTimeout(pinToBottom, delay));
    return () => {
      for (const timer of settle) window.clearTimeout(timer);
      childList.disconnect();
      observer?.disconnect();
    };
  }, [showCreate, transcriptPaneNode, baseTranscript.length, pinTranscriptToBottom]);

  const composerSetup = showCreate ? (
    <div className="conversation-composer-setup">
      <span className="conversation-composer-model-label">{copy.composerProject}</span>
      <ProjectPicker
        copy={copy}
        value={project}
        disabled={busy}
        onChange={selectProject}
      />
      <span className="conversation-composer-model-label">{copy.branch}</span>
      <BranchPicker
        copy={copy}
        value={selectedBranch}
        projectId={project?.id}
        disabled={busy}
        onChange={setSelectedBranch}
      />
    </div>
  ) : null;

  return (
    <>
      {modalContextHolder}
      {error ? <ErrorBanner message={error} /> : null}
      <section className="conversations-layout" aria-label={copy.conversationsDescription}>
        <Group
          id="conversation-panels"
          className="conversation-panel-group"
          defaultLayout={savedLayout ?? { [workspacePanelId]: 100, [filesPanelId]: 0 }}
          onLayoutChanged={handleLayoutChanged}
        >
        <Panel id={workspacePanelId} className="conversation-workspace-panel" defaultSize={100} minSize={240}>
        <section className="conversation-workspace">
          <Tabs
            className="conversation-tabs"
            activeKey={detailTab}
            onChange={(key) => setDetailTab(key as ConversationDetailTab)}
            destroyOnHidden
            tabBarExtraContent={{
              // 仓库信息与标签页同处一行，减少纵向占用。
              right: (
                <div className="conversation-workspace-meta">
                  {showCreate ? (
                    <Typography.Text strong className="conversation-workspace-project">{copy.newConversation}</Typography.Text>
                  ) : currentConversation ? (
                    <>
                      <RepositoryInfoPopover
                        open={repoInfoOpen}
                        onOpenChange={setRepoInfoOpen}
                        projectId={currentConversation.projectId}
                        copy={copy}
                        currentBranch={currentConversation.targetBranch}
                        pinnedSha={currentConversation.messages.at(-1)?.headSha}
                        baseSha={currentConversation.baseSha}
                      >
                        <button
                          type="button"
                          className="conversation-workspace-repo"
                          aria-label={copy.conversationRepositoryInfo}
                          aria-expanded={repoInfoOpen}
                        >
                          <MiddleEllipsis text={currentConversation.projectName} className="conversation-workspace-project" />
                        </button>
                      </RepositoryInfoPopover>
                      {hasActiveTurn ? <Tag color="processing">{copy.statuses.running}</Tag> : null}
                      {changePaths.length ? (
                        <>
                          <Tag
                            className="conversation-changes-tag is-clickable"
                            title={changePaths.join("\n")}
                            role="button"
                            tabIndex={0}
                            onClick={() => setDetailTab("changes")}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setDetailTab("changes");
                              }
                            }}
                          >
                            {copy.conversationChangesTemplate.replace("{count}", String(changePaths.length))}
                          </Tag>
                          <Button
                            className="conversation-discard-changes"
                            type="link"
                            size="small"
                            disabled={hasActiveTurn}
                            onClick={() => confirmDiscardChanges()}
                          >
                            {copy.conversationDiscardChanges}
                          </Button>
                        </>
                      ) : null}
                    </>
                  ) : (
                    <Typography.Text strong className="conversation-workspace-project">{copy.conversationsTitle}</Typography.Text>
                  )}
                  <Button
                    className={`conversation-file-toggle${filesCollapsed ? "" : " is-active"}`}
                    type="text"
                    size="small"
                    aria-label={filesCollapsed ? copy.filePanelOpen : copy.filePanelClose}
                    aria-pressed={!filesCollapsed}
                    title={filesCollapsed ? copy.filePanelOpen : copy.filePanelClose}
                    onClick={toggleFilesPanel}
                  >
                    <FilesIcon />
                  </Button>
                </div>
              ),
            }}
            items={[
              {
                key: "chat",
                label: copy.conversationTabChat,
                children: (
                  <div className="conversation-chat">
                    <div
                      className={`conversation-transcript-pane${showCreate ? " conversation-setup-pane" : " has-turn-nav"}`}
                      ref={attachTranscriptPane}
                      onScroll={handleTranscriptScroll}
                    >
                      {!showCreate && currentConversation?.systemPrompt ? (
                        <ExpandableText
                          label={copy.traceSystemPrompt}
                          value={currentConversation.systemPrompt}
                          className="conversation-system-prompt"
                        />
                      ) : null}
                      {showCreate ? (
                        <div className="conversation-start">
                          <Welcome
                            className="conversation-welcome"
                            variant="borderless"
                            icon={<span className="conversation-welcome-icon" aria-hidden="true">C</span>}
                            title={copy.conversationWelcomeTitle}
                            description={copy.conversationWelcomeDescription}
                          />
                          <div className="conversation-welcome-setup">{composerSetup}</div>
                          <Prompts
                            className="conversation-prompts"
                            title={copy.conversationSuggestions}
                            items={suggestionItems}
                            wrap
                            onItemClick={({ data }) => applyPrompt(data.key)}
                          />
                        </div>
                      ) : currentConversation && bubbleItems.length ? (
                        <>
                          {/* 长会话默认只挂载最近若干轮；更早的消息按需展开。 */}
                          {visibleFrom > 0 ? (
                            <div className="conversation-earlier-messages">
                              <button
                                type="button"
                                onClick={() => setVisibleMessageCount((current) => current + transcriptWindowSize)}
                              >
                                {copy.conversationLoadEarlier.replace("{count}", String(visibleFrom))}
                              </button>
                            </div>
                          ) : null}
                          <Bubble.List
                            className="conversation-transcript"
                            items={bubbleItems}
                            role={{
                              user: { placement: "end", variant: "filled" },
                              ai: { placement: "start", variant: "outlined" },
                            }}
                          />
                        </>
                      ) : <Welcome className="conversation-welcome conversation-welcome-empty" variant="borderless" title={copy.conversationPlaceholder} />}
                    </div>
                    {!showCreate ? (
                      <ConversationTurnNav
                        items={turnNavItems}
                        activeId={activeTurnNavId}
                        copy={copy}
                        locale={locale}
                        onSelect={scrollToTurn}
                      />
                    ) : null}
                    <div
                      className={`conversation-composer-area${draggingAttachment ? " is-dragging-attachment" : ""}`}
                      onPaste={handleComposerPaste}
                      onDragOver={(event) => {
                        if (uploadingAttachment) return;
                        event.preventDefault();
                        setDraggingAttachment(true);
                      }}
                      onDragLeave={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingAttachment(false);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        setDraggingAttachment(false);
                        void uploadFiles(Array.from(event.dataTransfer.files));
                      }}
                    >
                    {draggingAttachment ? <div className="conversation-drop-overlay">{copy.dropFileHint}</div> : null}
                    {stalledReply && stalledReply.conversationId === selectedConversationId ? (
                      <Alert
                        className="conversation-stalled-reply"
                        type="warning"
                        showIcon
                        title={copy.conversationReplyStalled}
                        action={(
                          <Space size={4}>
                            <Button size="small" type="primary" disabled={busy} onClick={retryStalledReply}>
                              {copy.conversationReplyStalledRetry}
                            </Button>
                            <Button size="small" type="text" onClick={() => setStalledReply(null)}>
                              {copy.conversationReplyStalledDismiss}
                            </Button>
                          </Space>
                        )}
                      />
                    ) : null}
                    {interjectNotice ? (
                      <div className={`conversation-interject-notice${interjectNotice === "delivered" ? " is-delivered" : ""}`} role="status">
                        {interjectNotice === "queued" ? copy.interjectQueued : copy.interjectDelivered}
                      </div>
                    ) : null}
                    {showScrollBottom ? (
                      <button
                        type="button"
                        className="conversation-scroll-bottom"
                        onClick={scrollTranscriptToBottom}
                        aria-label={copy.scrollToBottom}
                        title={copy.scrollToBottom}
                      >
                        <ScrollBottomIcon />
                        {copy.scrollToBottom}
                      </button>
                    ) : null}
                    {commandSuggestions.length ? (
                      <div ref={commandMenuRef} className="conversation-command-suggestions" aria-label={copy.commandHint}>
                        {commandSuggestions.map(({ command, description, fullDescription }, index) => (
                          <button
                            key={command}
                            type="button"
                            className={`conversation-command-suggestion${index === commandIndex ? " is-selected" : ""}`}
                            title={fullDescription}
                            onMouseEnter={() => setCommandIndex(index)}
                            onClick={() => {
                              setDraftMessage(`/${command} `);
                              setCommandIndex(0);
                              composerRef.current?.focus();
                            }}
                          >
                            <code>/{command}</code>
                            <span>{description}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {followUps.length ? (
                      <div className="conversation-followup-queue" aria-label={copy.followUpQueueLabel}>
                        <div className="conversation-followup-queue-head">
                          <span>{copy.followUpQueueLabel}</span>
                          <span>{copy.followUpQueueHint}</span>
                        </div>
                        {followUps.map((item, index) => (
                          <div className="conversation-followup-item" key={item.id}>
                            <span className="conversation-followup-index">{index + 1}</span>
                            <span className="conversation-followup-content" title={item.content}>
                              {item.content.replace(/\s+/g, " ").slice(0, 120)}
                            </span>
                            <button type="button" aria-label={copy.moveUp} title={copy.moveUp} disabled={index === 0} onClick={() => void changeFollowUp(item.id, "up")}>↑</button>
                            <button type="button" aria-label={copy.moveDown} title={copy.moveDown} disabled={index === followUps.length - 1} onClick={() => void changeFollowUp(item.id, "down")}>↓</button>
                            <button type="button" aria-label={copy.removeQueued} title={copy.removeQueued} onClick={() => void changeFollowUp(item.id, "remove")}>×</button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      multiple
                      accept="text/*,.md,.txt,.csv,.json,.jsonl,.yaml,.yml,.toml,.xml,.py,.js,.jsx,.mjs,.cjs,.ts,.tsx,.mts,.cts,.html,.htm,.css,.scss,.less,.java,.go,.rs,.c,.h,.cc,.cpp,.hpp,.cs,.rb,.php,.sh,.bash,.zsh,.sql,.lua,.swift,.kt,.scala,.vue,.svelte,.ini,.cfg,.conf,.env,.gitignore,.dockerfile,.gradle,.tf,.proto,.graphql,image/png,image/jpeg,image/gif,image/webp,.png,.jpg,.jpeg,.gif,.webp"
                      style={{ display: "none" }}
                      onChange={(event) => {
                        const files = Array.from(event.target.files ?? []);
                        event.target.value = "";
                        void uploadFiles(files);
                      }}
                    />
                    <Sender
                      ref={composerRef}
                      className="conversation-composer"
                      style={{ width: "100%" }}
                      aria-label={copy.initialMessage}
                      value={draftMessage}
                      placeholder={showCreate ? copy.initialMessagePlaceholder : copy.replyPlaceholder}
                      disabled={busy}
                      autoSize={{ minRows: 3, maxRows: 10 }}
                      onChange={(value) => {
                        if (historyNavigation.current) historyNavigation.current = false;
                        else setHistoryIndex(-1);
                        setDraftMessage(value.slice(0, 20_000));
                      }}
                      onKeyDown={handleComposerKeyDown}
                      header={attachments.length ? (
                        <div className="conversation-attachment-list">
                          <div className="conversation-attachment-chips">
                            {attachments.map((item) => (
                              <span
                                key={item.id}
                                className="conversation-attachment-chip"
                                title={item.filename}
                                role="button"
                                tabIndex={0}
                                onClick={() => openAttachmentPreview(item)}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault();
                                    openAttachmentPreview(item);
                                  }
                                }}
                              >
                                {item.mime.startsWith("image/") && (item.draft || selectedConversationId) ? (
                                  <img
                                    className="conversation-attachment-thumb"
                                    src={attachmentSource(item, "image")}
                                    alt=""
                                    onError={(event) => { event.currentTarget.style.visibility = "hidden"; }}
                                  />
                                ) : (
                                  <span className="conversation-attachment-icon"><FileIcon /></span>
                                )}
                                <span className="conversation-attachment-info">
                                  <span className="conversation-attachment-name">{item.filename}</span>
                                  <span className="conversation-attachment-kind">{attachmentKind(item.mime, item.filename)}</span>
                                </span>
                                <button
                                  type="button"
                                  className="conversation-attachment-remove"
                                  aria-label={`${copy.removeAttachment}: ${item.filename}`}
                                  title={copy.removeAttachment}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void removeAttachment(item.id);
                                  }}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                          {uploadNotice ? (
                            <div className="conversation-upload-notice" role="status">{uploadNotice}</div>
                          ) : null}
                          {attachments.some((item) => item.mime.startsWith("image/")) && !uploadLimits.visionSupported ? (
                            <div className="conversation-attachment-warning" role="status">{copy.attachmentVisionUnsupported}</div>
                          ) : null}
                        </div>
                      ) : undefined}
                      onSubmit={(message) => submitMessage(message)}
                      footer={(
                        <div className="conversation-composer-footer">
                          <button
                            type="button"
                            className="conversation-attach-button"
                            aria-label={copy.attachFile}
                            title={uploadingAttachment ? copy.uploadingAttachment : copy.attachFileHint}
                            disabled={busy || uploadingAttachment || attachments.length >= uploadLimits.maxPerMessage}
                            onClick={() => attachmentInputRef.current?.click()}
                          >
                            <span aria-hidden="true">+</span>
                          </button>
                          <ComposerModelPicker copy={copy} disabled={busy} />
                          <button
                            type="button"
                            className="conversation-queue-button"
                            aria-label={copy.queue}
                            title={`${copy.queueHint} ${copy.queueShortcutHint}`}
                            disabled={busy || !draftMessage.trim() || attachments.length > 0}
                            onClick={() => {
                              const queued = draftMessage.trim();
                              if (queued) void submitMessage(queued, "queue");
                            }}
                          >
                            <span>{copy.queue}</span>
                            <kbd className="conversation-queue-shortcut">⌘/Ctrl ↵</kbd>
                          </button>
                          {isTurnActive ? (
                            <button
                              type="button"
                              className="conversation-stop-button"
                              aria-label={cancelling ? copy.cancelTurning : copy.cancelTurn}
                              title={cancelling ? copy.cancelTurning : copy.cancelTurn}
                              disabled={cancelling}
                              onClick={() => void cancelActiveTurn()}
                            >
                              <StopIcon />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="conversation-send-button"
                            aria-label={isTurnActive
                              ? copy.interject
                              : showCreate ? copy.createConversationLabel : copy.sendMessage}
                            title={isTurnActive ? copy.interjectHint : copy.sendMessage}
                            disabled={busy || !draftMessage.trim()}
                            onClick={() => {
                              const message = draftMessage.trim();
                              if (message) void submitMessage(message);
                            }}
                          >
                            <span aria-hidden="true">↑</span>
                          </button>
                        </div>
                      )}
                      suffix={false}
                    />
                    {!showCreate && selectedConversationId ? (
                      <ContextBrief
                        conversationId={selectedConversationId}
                        copy={copy}
                        locale={locale}
                        refreshToken={refreshToken}
                        onOpen={() => setDetailTab("context")}
                      />
                    ) : null}
                    </div>
                  </div>
                ),
              },
              {
                key: "changes",
                label: copy.conversationTabChanges,
                children: (
                  <div className="conversation-tab-pane">
                    {selectedConversationId ? <ConversationGitChanges conversationId={selectedConversationId} copy={copy} /> : null}
                  </div>
                ),
              },
              {
                key: "context",
                label: copy.conversationTabContext,
                children: (
                  <div className="conversation-tab-pane">
                    {selectedConversationId ? (
                      <ContextPanel
                        conversationId={selectedConversationId}
                        copy={copy}
                        locale={locale}
                        refreshToken={refreshToken}
                      />
                    ) : null}
                  </div>
                ),
              },
              {
                key: "trace",
                label: copy.conversationTabTrace,
                children: (
                  <div className="conversation-tab-pane conversation-trace-pane">
                    <Suspense fallback={<div className="conversation-tab-pane-loading">{copy.attachmentPreviewLoading}</div>}>
                      <ConversationTraceTab
                        conversationId={selectedConversationId}
                        messages={currentConversation?.messages ?? []}
                        copy={copy}
                        locale={locale}
                        refreshToken={refreshToken}
                        onUpdated={onUpdated}
                      />
                    </Suspense>
                  </div>
                ),
              },
              {
                key: "git",
                label: copy.conversationTabGit,
                children: (
                  <div className="conversation-tab-pane">
                    {selectedConversationId ? <ConversationGitGraph conversationId={selectedConversationId} copy={copy} /> : null}
                  </div>
                ),
              },
              {
                key: "executions",
                label: copy.conversationTabExecutions,
                children: (
                  <div className="conversation-tab-pane">
                    {selectedConversationId ? (
                      <ExecutionHistoryTab
                        conversationId={selectedConversationId}
                        copy={copy}
                        locale={locale}
                        refreshToken={refreshToken}
                      />
                    ) : null}
                  </div>
                ),
              },
              {
                key: "stats",
                label: copy.conversationTabStats,
                children: (
                  <div className="conversation-tab-pane">
                    <Suspense fallback={<div className="conversation-tab-pane-loading">{copy.attachmentPreviewLoading}</div>}>
                      <ConversationStatsTab
                        conversationId={selectedConversationId}
                        copy={copy}
                        locale={locale}
                        refreshToken={refreshToken}
                        onUpdated={onUpdated}
                      />
                    </Suspense>
                  </div>
                ),
              },
              {
                key: "records",
                label: copy.traceRecords,
                children: (
                  <div className="conversation-tab-pane">
                    <Suspense fallback={<div className="conversation-tab-pane-loading">{copy.attachmentPreviewLoading}</div>}>
                      <ConversationRecordsTab
                        conversationId={selectedConversationId}
                        copy={copy}
                        locale={locale}
                        refreshToken={refreshToken}
                        onUpdated={onUpdated}
                      />
                    </Suspense>
                  </div>
                ),
              },
            ]}
          />
        </section>
        </Panel>
        <Separator id="separator-workspace-files" className="conversation-separator" />
        <Panel
          id={filesPanelId}
          panelRef={filesPanelRef}
          className="conversation-files-panel"
          collapsible
          collapsedSize={0}
          defaultSize={340}
          minSize={220}
          maxSize={720}
        >
          {filesCollapsed ? null : (
            <ConversationFilePanel
              conversationId={selectedConversationId}
              copy={copy}
              onClose={toggleFilesPanel}
            />
          )}
        </Panel>
        </Group>
      </section>
      <Modal
        open={Boolean(previewing)}
        title={previewing ? `${copy.attachmentPreviewTitle} · ${previewing.filename}` : copy.attachmentPreviewTitle}
        footer={null}
        width="min(1040px, 92vw)"
        centered
        styles={{ body: { padding: 12 } }}
        onCancel={() => setPreviewing(null)}
        destroyOnHidden
      >
        {previewing ? (
          <div className="conversation-attachment-preview">
            {previewError ? (
              <div className="conversation-attachment-preview-error">{copy.attachmentPreviewFailed}</div>
            ) : previewing.mime.startsWith("image/") ? (
              <ImagePreview
                src={attachmentSource(previewing, "image")}
                alt={previewing.filename}
                copy={copy}
              />
            ) : previewText ? (
              <Suspense fallback={<div className="conversation-attachment-preview-loading">{copy.attachmentPreviewLoading}</div>}>
                <CodeViewer
                  path={previewing.filename}
                  value={previewText}
                  readOnlyMessage={copy.filePanelReadOnlyMessage}
                />
              </Suspense>
            ) : (
              <div className="conversation-attachment-preview-loading">{copy.attachmentPreviewLoading}</div>
            )}
          </div>
        ) : null}
      </Modal>
    </>
  );
}
