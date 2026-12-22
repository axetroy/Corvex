import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { describeSessionTool, formatTraceDuration } from "../lib/format.js";
import { isAtScrollBottom } from "../lib/scroll.js";
import { translate } from "../lib/i18n.js";
import type { Copy } from "../lib/i18n.js";
import { parseTraceValue } from "../lib/trace.js";
import { parseDisplayPlanSteps } from "../lib/planDisplay.js";
import { normalizeAssistantText } from "../lib/message-text.js";
import type { ConversationToolCall } from "../lib/types.js";
import { ConversationExecTerminal, type ExecDisplay } from "./ConversationExecTerminal.js";
import { MiddleEllipsis } from "./MiddleEllipsis.js";
import { BookIcon, CheckIcon, SearchIcon, WrenchIcon } from "./icons.js";
import { commandFromToolInput } from "./execDisplay.js";

/**
 * 一轮对话中按发生顺序排列的展示项：
 * - 思考与工具调用合并成一段「过程」，整段可折叠展开；
 * - 助手每次产出的正文直接作为 markdown 结果常显。
 * 过程会脱敏落库，刷新后仍可还原；工具事件带调用 ID，重连后按 ID 合并。
 */
export type ConversationTimelineSegment =
  | { kind: "thinking"; key: string; text: string; durationMs?: number }
  | { kind: "text"; key: string; text: string }
  | { kind: "context"; key: string; text: string; count?: number }
  /** 轮次运行期间用户的插话，和思考/工具调用按发生顺序排在同一条过程里。 */
  | { kind: "interjection"; key: string; text: string }
  | { kind: "tool"; key: string; id: string; call: ConversationToolCall };

type TextSegment = Extract<ConversationTimelineSegment, { kind: "text" }>;
type ThinkingSegment = Extract<ConversationTimelineSegment, { kind: "thinking" }>;
type ToolSegment = Extract<ConversationTimelineSegment, { kind: "tool" }>;
type SingleSegment = Exclude<ConversationTimelineSegment, TextSegment | ThinkingSegment | ToolSegment>;
type ProcessSegment = ThinkingSegment | ToolSegment;

type FlowItem =
  | { type: "text"; segment: TextSegment }
  | { type: "process"; key: string; segments: ProcessSegment[] }
  | { type: "single"; segment: SingleSegment }
  /** 子代理卡片等过程附属块，始终排在最终回答之前。 */
  | { type: "before-final"; key: string; node: ReactNode };

/** 会修改文件的工具，过程摘要里归到「编辑」。 */
const editToolNames = new Set(["edit_file", "write_file", "delete_file", "move_file", "copy_file"]);
/** 只读的文件/仓库/网页工具，过程摘要里归到「读取」。 */
const readToolNames = new Set([
  "read_file", "read_dir", "stat", "tree", "glob", "search_text", "git_grep",
  "git_status", "git_log", "git_show", "git_diff", "git_branches", "web_fetch", "web_search",
  "list_turns", "get_turn",
]);

/**
 * 把一段过程压成一行可读摘要。思考也是得出结果的过程之一，和工具调用一起计入步骤总数；
 * 思考次数单独返回，作为步骤构成的细分展示。
 */
function summarizeProcess(
  segments: readonly ProcessSegment[],
  copy: Copy,
): { text: string; failed: number; steps: number; thinking: number } {
  let edited = 0;
  let commands = 0;
  let reads = 0;
  let other = 0;
  let failed = 0;
  let steps = 0;
  let thinking = 0;
  for (const segment of segments) {
    if (segment.kind === "thinking") {
      steps += 1;
      thinking += 1;
      continue;
    }
    if (segment.kind !== "tool") continue;
    steps += 1;
    const name = segment.call.name;
    if (name === "run_command") commands += 1;
    else if (editToolNames.has(name)) edited += 1;
    else if (readToolNames.has(name)) reads += 1;
    else other += 1;
    if (segment.call.status === "failed") failed += 1;
  }
  const parts: string[] = [];
  if (edited) parts.push(copy.conversationFlowEdited.replace("{count}", String(edited)));
  if (commands) parts.push(copy.conversationFlowCommands.replace("{count}", String(commands)));
  if (reads) parts.push(copy.conversationFlowReads.replace("{count}", String(reads)));
  if (other) parts.push(copy.conversationFlowOther.replace("{count}", String(other)));
  return { text: parts.join(" · "), failed, steps, thinking };
}

/** 工具描述很长时按实际字宽均分开头与结尾，中间用省略号；完整文本留在 title。 */
const ToolCallName = memo(function ToolCallName({ text }: { text: string }) {
  return <MiddleEllipsis text={text} className="conversation-tool-call-name" />;
});

/** 工具种类图标：读/搜/执行/改动分别用不同图形，一眼能看出这一步在做什么。
 * 图标判定用的两个工具名集合抽到模块层，避免每次渲染（含 60ms 流式 flush）重新分配。 */
const toolIconSearch = new Set(["search_text", "git_grep", "web_search", "find_allowed_files", "glob"]);
const toolIconRead = new Set([
  "read_file", "read_dir", "tree", "stat", "web_fetch", "list_turns", "get_turn",
  "git_status", "git_log", "git_show", "git_diff", "git_branches",
]);

function ToolKindIcon({ name }: { name: string }) {
  if (name === "run_command") {
    return <span className="conversation-tool-kind-icon is-command" aria-hidden="true">›_</span>;
  }
  const icon = toolIconSearch.has(name) ? <SearchIcon />
    : toolIconRead.has(name) || name.startsWith("git_") ? <BookIcon />
      : <WrenchIcon />;
  return <span className="conversation-tool-kind-icon" aria-hidden="true">{icon}</span>;
}

/** 固定在行尾的状态图标：成功/失败/运行中同宽，避免文字长短造成抖动。 */
function ToolStatusIcon({ status, label }: { status: string; label: string }) {
  const className = `conversation-tool-status-icon is-${status}`;
  return (
    <span className={className} title={label} role="img" aria-label={label}>
      {status === "succeeded" ? <CheckIcon />
        : status === "failed" ? <span aria-hidden="true">✕</span>
          : <span aria-hidden="true">◌</span>}
    </span>
  );
}

/**
 * 展开动画结束后解除折叠容器的 grid 轨道与裁剪限制。
 * 部分浏览器在 0fr→1fr 过渡完成后会把 1fr 缓存为展开瞬间的像素高度，
 * 流式思考/终端内容继续增长时会被 overflow: hidden 裁掉，直到收起再展开才重新测量。
 */
function useCollapseSettled(open: boolean): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!open) {
      setSettled(false);
      return;
    }
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setSettled(true);
      return;
    }
    // 略长于 180ms 的展开过渡，避免动画尚未结束就切到 block 造成跳变。
    const timer = window.setTimeout(() => setSettled(true), 220);
    return () => window.clearTimeout(timer);
  }, [open]);
  return settled;
}

/** 思考文本在流式输出时会自动贴底；一旦用户向上翻阅就停止跟随。 */
const ThinkingContent = memo(function ThinkingContent({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  /** 用户是否停留在底部；初始为 true，流式开始时自然跟随最新内容。 */
  const pinned = useRef(true);

  useEffect(() => {
    const node = ref.current;
    if (!node || !pinned.current) return;
    node.scrollTop = node.scrollHeight;
  }, [text]);

  return (
    <div
      className="conversation-thinking-content"
      ref={ref}
      onScroll={(event) => {
        const node = event.currentTarget;
        pinned.current = isAtScrollBottom(node.scrollTop, node.clientHeight, node.scrollHeight);
      }}
    >
      {text}
    </div>
  );
});

/** 一条思考：默认折叠，点开才显示内容。 */
const ThinkingRow = memo(function ThinkingRow({ segment, copy }: { segment: ThinkingSegment; copy: Copy }) {
  const [open, setOpen] = useState(false);
  const settled = useCollapseSettled(open);
  return (
    <div className={`conversation-thinking-row${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="conversation-thinking-row-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="conversation-tool-chevron" aria-hidden="true">▸</span>
        <span className="conversation-tool-kind-icon is-thinking" aria-hidden="true">✳</span>
        <span>{copy.conversationThinking}</span>
        {segment.durationMs === undefined ? null : (
          <span className="conversation-tool-call-duration">
            {formatTraceDuration(segment.durationMs, copy)}
          </span>
        )}
      </button>
      <div className={`conversation-collapse-body${settled ? " is-settled" : ""}`}>
        <div className="conversation-collapse-inner">
          <div className="conversation-thinking-body">
            <ThinkingContent text={segment.text} />
          </div>
        </div>
      </div>
    </div>
  );
});

/** 一条工具调用：默认折叠，点开看参数/输出/终端；行尾显示状态与耗时。 */
const ToolRow = memo(function ToolRow({
  segment, execs, conversationId, turnId, copy,
}: {
  segment: ToolSegment;
  execs?: ReadonlyMap<string, ExecDisplay>;
  conversationId?: string;
  turnId?: string;
  copy: Copy;
}) {
  const [open, setOpen] = useState(false);
  const settled = useCollapseSettled(open);
  const isCommand = segment.call.name === "run_command";
  const exec = isCommand ? execs?.get(segment.id) : undefined;
  return (
    <div className={`conversation-tool-row${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="conversation-tool-row-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="conversation-tool-chevron" aria-hidden="true">▸</span>
        <ToolKindIcon name={segment.call.name} />
        {isCommand ? (
          <>
            <span className="conversation-tool-command-label">{copy.conversationCommandLabel}</span>
            <code className="conversation-tool-command" title={commandFromToolInput(segment.call.input)}>
              {commandFromToolInput(segment.call.input)}
            </code>
          </>
        ) : (
          <ToolCallName text={describeSessionTool(segment.call.name, parseTraceValue(segment.call.input), null, copy)} />
        )}
        {segment.call.durationMs === null ? null : (
          <span className="conversation-tool-call-duration">
            {formatTraceDuration(segment.call.durationMs, copy)}
          </span>
        )}
        <ToolStatusIcon
          status={segment.call.status}
          label={translate(copy.traceStatuses, segment.call.status)}
        />
      </button>
      <div className={`conversation-collapse-body${settled ? " is-settled" : ""}`}>
        <div className="conversation-collapse-inner">
          <div className="conversation-tool-row-body">
          {isCommand && exec ? (
            <ConversationExecTerminal
              entry={exec}
              conversationId={conversationId}
              turnId={turnId}
              copy={copy}
            />
          ) : null}
          {segment.call.name === "record_plan" ? (
            <div className="conversation-plan">
              <div className="conversation-plan-label">{copy.conversationPlan}</div>
              <ol className="conversation-plan-steps">
                {parseDisplayPlanSteps(segment.call.input).map((step, index) => (
                  <li className={`conversation-plan-step is-${step.status}`} key={`${segment.key}-${index}`}>
                    {step.text}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          {!(isCommand && exec) && segment.call.name !== "record_plan" && segment.call.input ? (
            <div className="conversation-tool-row-block">
              <span className="conversation-tool-call-label">{copy.conversationToolParameters}</span>
              <pre className="conversation-tool-call-input">{segment.call.input}</pre>
            </div>
          ) : null}
          {!(isCommand && exec) && segment.call.output ? (
            <div className="conversation-tool-row-block">
              <span className="conversation-tool-call-label">{copy.conversationToolOutput}</span>
              <pre className="conversation-tool-call-output">{segment.call.output}</pre>
            </div>
          ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});

/** 可折叠的过程组：思考与工具调用按发生顺序排列。 */
const ProcessGroup = memo(function ProcessGroup({
  item, isOpen, onToggle, active, copy, execs, conversationId, turnId,
}: {
  item: Extract<FlowItem, { type: "process" }>;
  isOpen: boolean;
  onToggle: () => void;
  active: boolean;
  copy: Copy;
  execs?: ReadonlyMap<string, ExecDisplay>;
  conversationId?: string;
  turnId?: string;
}) {
  const settled = useCollapseSettled(isOpen);
  const summary = summarizeProcess(item.segments, copy);
  // 只有组内确实还有未结束的工具才转圈。轮次已结束时消息级 active 可能短暂滞后，
  // 不能仅凭它判断「还在执行」，否则折叠的历史步骤会一直显示 Loading。
  const hasRunningTool = item.segments.some((segment) =>
    segment.kind === "tool" &&
    segment.call.status === "running");
  return (
    <div className={`conversation-process-group${isOpen ? " is-open" : ""}`}>
      <button
        type="button"
        className="conversation-process-toggle"
        aria-expanded={isOpen}
        onClick={onToggle}
      >
        <span className="conversation-tool-chevron conversation-process-chevron" aria-hidden="true">▸</span>
        {active && hasRunningTool ? <span className="conversation-process-spinner" aria-hidden="true" /> : null}
        {summary.steps > 0 ? (
          <span className="conversation-process-toggle-title">
            {copy.conversationProcessTemplate.replace("{count}", String(summary.steps))}
          </span>
        ) : null}
        {summary.thinking > 0 ? (
          <span className="conversation-process-toggle-detail">
            {copy.conversationFlowThinking.replace("{count}", String(summary.thinking))}
          </span>
        ) : null}
        {summary.text ? (
          <span className="conversation-process-toggle-detail">{summary.text}</span>
        ) : null}
        {summary.failed > 0 ? (
          <span className="conversation-flow-failed">
            {copy.conversationFlowFailed.replace("{count}", String(summary.failed))}
          </span>
        ) : null}
      </button>
      <div className={`conversation-collapse-body${settled ? " is-settled" : ""}`}>
        <div className="conversation-collapse-inner">
          <div className="conversation-process-body">
          {item.segments.map((segment) => segment.kind === "thinking" ? (
            <ThinkingRow key={segment.key} segment={segment} copy={copy} />
          ) : (
            <ToolRow
              key={segment.key}
              segment={segment}
              execs={execs}
              conversationId={conversationId}
              turnId={turnId}
              copy={copy}
            />
          ))}
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * 一轮对话的平铺时间线：助手正文常显为 markdown；
 * 思考与工具调用合并成一段可折叠的过程，不再逐条使用 <details>。
 */
export const ConversationTimeline = memo(function ConversationTimeline({
  segments,
  active,
  copy,
  execs,
  conversationId,
  turnId,
  finalText,
  renderAssistantText,
  beforeFinal,
}: {
  segments: readonly ConversationTimelineSegment[];
  active: boolean;
  copy: Copy;
  /** 命令执行状态，按工具调用 ID（execId）索引；run_command 工具调用在此渲染为终端。 */
  execs?: ReadonlyMap<string, ExecDisplay>;
  conversationId?: string;
  turnId?: string;
  /** 最终回答正文；与中间回复走同一套渲染，都属于正文。 */
  finalText?: string;
  /** 助手正文的渲染器；由对话页注入 markdown 组件，避免本组件依赖浏览器专用包。 */
  renderAssistantText?: (text: string) => ReactNode;
  /** 插在最终回答前的附加块（子代理卡片）；不存在时不渲染。 */
  beforeFinal?: ReactNode;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const items = useMemo<FlowItem[]>(() => {
    const result: FlowItem[] = [];
    let process: ProcessSegment[] = [];
    const flushProcess = () => {
      if (!process.length) return;
      result.push({ type: "process", key: `process-${result.length}`, segments: process });
      process = [];
    };
    segments.forEach((segment) => {
      if (segment.kind === "thinking" || segment.kind === "tool") {
        process.push(segment);
        return;
      }
      flushProcess();
      if (segment.kind === "text") {
        if (normalizeAssistantText(segment.text)) result.push({ type: "text", segment });
      } else {
        result.push({ type: "single", segment });
      }
    });
    flushProcess();
    // 子代理卡片属于过程附属信息，排在思考/工具之后、最终回答之前。
    if (beforeFinal) result.push({ type: "before-final", key: "before-final", node: beforeFinal });
    // 最终回答与中间回复同构渲染；已出现在过程里的相同正文不重复输出。
    const answer = normalizeAssistantText(finalText ?? "");
    if (answer) {
      const last = result.at(-1);
      if (!(last?.type === "text" && normalizeAssistantText(last.segment.text) === answer)) {
        result.push({
          type: "text",
          segment: { kind: "text", key: "final-answer", text: finalText! },
        });
      }
    }
    return result;
  }, [segments, finalText, beforeFinal]);

  if (items.length === 0) return null;
  return (
    <div className={`conversation-flow${active ? " is-active" : ""}`}>
      {items.map((item) => {
        if (item.type === "before-final") {
          return <div className="conversation-before-final" key={item.key}>{item.node}</div>;
        }
        if (item.type === "text") {
          const isFinal = item.segment.key === "final-answer";
          return (
            <div className={`conversation-assistant-text${isFinal ? " is-final" : ""}`} key={item.segment.key}>
              {renderAssistantText
                ? renderAssistantText(normalizeAssistantText(item.segment.text))
                : normalizeAssistantText(item.segment.text)}
            </div>
          );
        }
        if (item.type === "process") {
          // 过程默认折叠；运行中只更新按钮上的计数，用户主动展开才看细节。
          const isOpen = expanded[item.key] ?? false;
          return (
            <ProcessGroup
              key={item.key}
              item={item}
              isOpen={isOpen}
              onToggle={() => setExpanded((current) => ({ ...current, [item.key]: !isOpen }))}
              active={active}
              copy={copy}
              execs={execs}
              conversationId={conversationId}
              turnId={turnId}
            />
          );
        }
        const segment = item.segment;
        if (segment.kind === "context") {
          return (
            <div className="conversation-context-notice" key={segment.key} role="status">
              <span className="conversation-context-notice-icon" aria-hidden="true">↻</span>
              <span>{segment.text}</span>
              {segment.count && segment.count > 1 ? (
                <span className="conversation-context-notice-count" title={copy.conversationNoticeRepeatCount}>
                  ×{segment.count}
                </span>
              ) : null}
            </div>
          );
        }
        if (segment.kind === "interjection") {
          return (
            <div className="conversation-interjection" key={segment.key}>
              <span className="conversation-interjection-label">{copy.conversationInterjection}</span>
              <span className="conversation-interjection-text">{segment.text}</span>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
});
