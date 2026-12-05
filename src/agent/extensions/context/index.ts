/**
 * 上下文扩展：把「每次请求前的上下文组成快照」与「压缩前后的观察与兜底」合成一个扩展，
 * 并且只通过一个事件出口向宿主汇报。
 *
 * 压缩进度、失败次数与事件 id 都由扩展自己持有，宿主不再传入可变对象，也不需要
 * 在多个模块之间对齐同一份状态；宿主只负责把事件映射成提示、轨迹与指标。
 */

import type { CompactionResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { redactSensitiveText } from "../../../redact.js";
import { estimateConservativeTokens } from "../../budget.js";
import type { TokenCounter } from "../../token-counter.js";
import { messageContentText } from "../../message-text.js";
import { messagesToText } from "../../message-text.js";

/** 上下文组成的分类；与运维台预算卡片保持同一套语义。 */
export const contextCategories = ["system", "tools", "user", "inject", "assistant", "tool"] as const;
export type ContextCategory = typeof contextCategories[number];

export interface ContextItem {
  category: ContextCategory;
  name: string;
  tokens: number;
  /** 已脱敏、限长的原文预览，仅用于展示。 */
  preview: string;
}

/** 一次模型请求前的上下文快照；由扩展产出并交给宿主落库。 */
export interface ContextSnapshotData {
  conversationId: string;
  turnId: string;
  requestSeq: number;
  createdAt: string;
  contextWindow: number;
  reservedOutput: number;
  threshold: number | null;
  estimatedTokens: number;
  breakdown: Record<ContextCategory, number>;
  counts: Record<ContextCategory, number>;
  items: ContextItem[];
  truncated: boolean;
}

/** 压缩前上下文里保留的一条消息；只取展示所需的角色与纯文本。 */
export interface ContextSnapshotMessage {
  role: string;
  text: string;
}

/** 一次压缩前快照：token 估计、消息列表以及是否被裁剪。 */
export interface ContextSnapshot {
  tokens: number | null;
  messages: ContextSnapshotMessage[];
  truncated: boolean;
}

const defaultMaxItems = 80;
const defaultMaxPreviewChars = 2_048;
const defaultMaxMessages = 40;
const defaultMaxChars = 16_000;
const textRoles = new Set(["user", "assistant", "system", "toolResult"]);

interface RawItem {
  category: ContextCategory;
  name: string;
  text: string;
}

/** Pi 把提示词拆进 system 消息的 sections：工具定义、规则、注入内容各有其章节名。 */
function categoryForSection(name: string): ContextCategory {
  if (name === "tools" || name === "rules") return "tools";
  if (name === "project_context" || name === "skills" || name === "addendum") return "inject";
  return "system";
}

/** 一条系统消息可能同时包含自定义提示词、若干章节与工具声明，需拆成多项。 */
function systemMessageItems(message: Record<string, unknown>): RawItem[] {
  const result: RawItem[] = [];
  const content = messageContentText(message.content, { nestedContent: true });
  if (content) result.push({ category: "system", name: "system prompt", text: content });

  const sections = message.sections;
  if (sections && typeof sections === "object" && !Array.isArray(sections)) {
    for (const [name, value] of Object.entries(sections as Record<string, unknown>)) {
      if (typeof value !== "string" || !value) continue;
      result.push({ category: categoryForSection(name), name, text: value });
    }
  }

  // 真实字段是 toolsAdded（SDK 也兼容旧字段 tools）。
  const tools = message.toolsAdded ?? message.tools;
  if (Array.isArray(tools) && tools.length > 0) {
    result.push({ category: "tools", name: "tool definitions", text: JSON.stringify(tools) });
  }
  return result;
}

function messageItems(message: Record<string, unknown>): RawItem[] {
  const role = message.role;
  if (role === "system") return systemMessageItems(message);
  const text = messageContentText(message.content, { nestedContent: true });
  if (!text) return [];
  if (role === "toolResult" || role === "tool") {
    const name = typeof message.toolName === "string" && message.toolName.trim()
      ? message.toolName.trim().slice(0, 120) : "tool";
    return [{ category: "tool", name, text }];
  }
  if (role === "assistant") return [{ category: "assistant", name: "assistant", text }];
  if (role === "user") {
    const injected = message.name === "project-guidance";
    return [{ category: injected ? "inject" : "user", name: injected ? "project-guidance" : "user", text }];
  }
  return [];
}

/** 从完整请求消息计算有界组成与逐项预览；token 数优先用 provider /tokenize。 */
export async function buildContextSnapshotData(
  messages: readonly Record<string, unknown>[],
  options: {
    conversationId: string;
    turnId: string;
    requestSeq: number;
    contextWindow: number;
    reservedOutput: number;
    threshold: number | null;
    tokenCounter?: TokenCounter;
    signal?: AbortSignal;
    maxItems?: number;
    maxPreviewChars?: number;
  },
): Promise<ContextSnapshotData> {
  const maxItems = options.maxItems ?? defaultMaxItems;
  const maxPreviewChars = options.maxPreviewChars ?? defaultMaxPreviewChars;
  const breakdown = Object.fromEntries(contextCategories.map((key) => [key, 0])) as Record<ContextCategory, number>;
  const counts = Object.fromEntries(contextCategories.map((key) => [key, 0])) as Record<ContextCategory, number>;
  const raw: RawItem[] = [];

  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    for (const item of messageItems(message as Record<string, unknown>)) {
      counts[item.category] += 1;
      raw.push(item);
    }
  }

  const allText = raw.map((item) => item.text).join("\n");
  const counted = await options.tokenCounter?.count(allText, options.signal).catch(() => undefined);
  const estimatedTokens = counted ?? estimateConservativeTokens(allText);
  const chars = raw.reduce((sum, item) => sum + item.text.length, 0) || 1;

  const items: ContextItem[] = [];
  for (const item of raw) {
    const tokens = Math.max(1, Math.round(estimatedTokens * item.text.length / chars));
    breakdown[item.category] += tokens;
    items.push({
      category: item.category,
      name: item.name,
      tokens,
      preview: redactSensitiveText(item.text).slice(0, maxPreviewChars),
    });
  }

  return {
    conversationId: options.conversationId,
    turnId: options.turnId,
    requestSeq: options.requestSeq,
    createdAt: new Date().toISOString(),
    contextWindow: options.contextWindow,
    reservedOutput: options.reservedOutput,
    threshold: options.threshold,
    estimatedTokens,
    breakdown,
    counts,
    // 消息按时间从旧到新排列；保留尾部才能展示当前请求真正相关的内容。
    items: items.slice(-maxItems),
    truncated: items.length > maxItems,
  };
}

function extractMessage(value: unknown): ContextSnapshotMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const role = typeof record.role === "string" ? record.role : "";
  if (!textRoles.has(role)) return undefined;
  const content = record.content;
  const text = messageContentText(content, { includeThinking: true });
  // 快照会随压缩轨迹落库并在 Trace 里展示；工具输出属于不可信数据，先脱敏再保留。
  if (typeof content === "string") return { role, text: redactSensitiveText(text) };
  return text ? { role, text: redactSensitiveText(text) } : undefined;
}

export { messagesToText };

/**
 * 把 SDK 的 AgentMessage 列表转成有界的上下文快照，供轨迹展示压缩前的上下文。
 * 只保留最近的若干条消息，并从较早的一端裁剪，避免把整段历史塞进 SQLite。
 */
export function buildContextSnapshot(
  messages: readonly unknown[],
  tokens: number | undefined,
  limits: { maxMessages?: number; maxChars?: number } = {},
): ContextSnapshot {
  const maxMessages = limits.maxMessages ?? defaultMaxMessages;
  const maxChars = limits.maxChars ?? defaultMaxChars;
  const extracted = messages.flatMap((message) => extractMessage(message) ?? []);
  const kept: ContextSnapshotMessage[] = [];
  let used = 0;
  let truncated = false;
  for (let index = extracted.length - 1; index >= 0; index -= 1) {
    const message = extracted[index]!;
    if (kept.length >= maxMessages) {
      truncated = true;
      break;
    }
    const remaining = maxChars - used;
    if (message.text.length > remaining) {
      if (remaining <= 1) {
        truncated = true;
        break;
      }
      kept.unshift({ ...message, text: `${message.text.slice(0, remaining - 1)}…` });
      truncated = true;
      break;
    }
    kept.unshift(message);
    used += message.text.length;
  }
  return {
    tokens: typeof tokens === "number" && Number.isFinite(tokens) ? tokens : null,
    messages: kept,
    truncated,
  };
}

/** 多次摘要失败后使用的确定性摘要：保留最近几条消息的原文，避免压缩反复失败。 */
export function buildFallbackSummary(snapshot: ContextSnapshot): string {
  const messages = snapshot.messages.slice(-6);
  const lines = messages.map((item) => `${item.role}: ${item.text}`);
  const joined = lines.join("\n\n").slice(0, 3_000);
  return [
    "Earlier conversation context (deterministic fallback after summarization failures):",
    joined || "(no text available)",
  ].join("\n\n");
}

/** 压缩触发信息：原因、当前 token、窗口与阈值，宿主据此拼用户可见文案。 */
export interface ContextTriggerDetail {
  reason?: string;
  tokens: number;
  window: number;
  threshold: number;
  /** SDK 的压缩保留窗口；有值时随事件带出，便于排查。 */
  reserveTokens?: number;
}

export interface CompactEventLike {
  preparation: {
    messagesToSummarize: unknown[];
    firstKeptEntryId: string;
    tokensBefore: number;
    previousSummary?: string;
  };
  reason?: string;
  signal?: AbortSignal;
}

export type DomainSummarizer = (
  event: CompactEventLike,
  snapshot: ContextSnapshot,
  signal?: AbortSignal,
) => Promise<CompactionResult | undefined>;

/**
 * 扩展对宿主的唯一输出。
 * `snapshot` 每次模型请求前一条；`compact-start` 在预热压缩前一条；失败与摘要异常各一条。
 */
export type ContextExtensionEvent =
  | { type: "snapshot"; snapshot: ContextSnapshotData }
  | { type: "compact-start"; id: string; snapshot: ContextSnapshot; trigger: ContextTriggerDetail }
  | { type: "compact-failed"; id: string; error?: string }
  | { type: "summarize-failed"; error: Error };

export interface ContextExtensionOptions {
  /** 会话与轮次标识；关闭快照时不使用，但仍用于压缩事件。 */
  ids: { conversationId: string; turnId: string };
  contextWindow: number;
  reservedOutput: number;
  /** 主动折叠阈值；写进快照与压缩提示，便于说明「为什么现在压缩」。 */
  threshold: number | null;
  /** 传入即产出每次请求前的组成快照；不传则完全不注册该钩子（省一次 token 计数）。 */
  inspect?: { maxItems?: number; maxPreviewChars?: number };
  tokenCounter?: TokenCounter;
  signal?: AbortSignal;
  /** 自定义压缩摘要；返回 undefined 表示交给 SDK 自己压缩。 */
  summarize?: DomainSummarizer;
  /**
   * 事件 id 生成器。宿主也用它给自己的兜底提示取号，保证一次压缩的开始与失败
   * 共用一个 id；不传则用自己的计数器。
   */
  nextId?: () => string;
  emit: (event: ContextExtensionEvent) => void;
}

/**
 * 注册上下文扩展：请求前快照 + 压缩观察 + 摘要失败兜底。
 * 事件 id、失败次数都由扩展自己维护，宿主只消费事件。
 */
export function createContextExtension(options: ContextExtensionOptions): (pi: ExtensionAPI) => void {
  let sequence = 0;
  let eventId = "";
  let failures = 0;

  const send = (event: ContextExtensionEvent): void => {
    try {
      options.emit(event);
    } catch (error) {
      console.warn("context extension emit failed", {
        type: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  /** 当前这次压缩的事件 id：同一次压缩的开始/失败共用一个 id，界面上就是同一条气泡。 */
  const openEventId = (): string => {
    if (!eventId) eventId = options.nextId?.() ?? `context-${++sequence}`;
    return eventId;
  };

  return (pi) => {
    if (options.inspect) {
      let requestSeq = 0;
      pi.on("context_with_system", async (event) => {
        requestSeq += 1;
        const snapshot = await buildContextSnapshotData(
          event.messages as unknown as Record<string, unknown>[],
          {
            conversationId: options.ids.conversationId,
            turnId: options.ids.turnId,
            contextWindow: options.contextWindow,
            reservedOutput: options.reservedOutput,
            threshold: options.threshold,
            requestSeq,
            ...(options.tokenCounter ? { tokenCounter: options.tokenCounter } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.inspect?.maxItems !== undefined ? { maxItems: options.inspect.maxItems } : {}),
            ...(options.inspect?.maxPreviewChars !== undefined ? { maxPreviewChars: options.inspect.maxPreviewChars } : {}),
          },
        );
        send({ type: "snapshot", snapshot });
      });
    }

    pi.on("session_before_compact", async (event) => {
      const snapshot = buildContextSnapshot(
        event.preparation.messagesToSummarize,
        event.preparation.tokensBefore,
      );
      const settings = event.preparation.settings as { reserveTokens?: number } | undefined;
      const actualTokens = await options.tokenCounter?.count(
        messagesToText(event.preparation.messagesToSummarize, { includeThinking: true }),
        event.signal,
      );
      send({
        type: "compact-start",
        id: openEventId(),
        snapshot,
        trigger: {
          ...(event.reason ? { reason: event.reason } : {}),
          tokens: actualTokens ?? snapshot.tokens ?? event.preparation.tokensBefore,
          window: options.contextWindow,
          threshold: options.threshold ?? 0,
          ...(typeof settings?.reserveTokens === "number" ? { reserveTokens: settings.reserveTokens } : {}),
        },
      });
      if (options.summarize) {
        try {
          const custom = await options.summarize(event as CompactEventLike, snapshot, event.signal);
          if (custom) return { compaction: custom };
        } catch (error) {
          send({
            type: "summarize-failed",
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
      }
      // 摘要失败过一次后改用确定性摘要：否则 SDK 会因为上下文仍超阈值而反复重试同一种压缩。
      if (failures < 1) return;
      const summary = buildFallbackSummary(snapshot);
      return {
        compaction: {
          summary,
          firstKeptEntryId: event.preparation.firstKeptEntryId,
          tokensBefore: event.preparation.tokensBefore,
          estimatedTokensAfter: Math.ceil(summary.length / 4),
        } satisfies CompactionResult,
      };
    });

    pi.on("session_compact_failed", (event) => {
      failures += 1;
      send({
        type: "compact-failed",
        id: openEventId(),
        ...(event.errorMessage ? { error: event.errorMessage } : {}),
      });
      // 这次压缩到此为止：下一次压缩重新分配事件 id，界面上另起一条提示。
      eventId = "";
    });
    pi.on("session_compact", () => {
      failures = 0;
      eventId = "";
    });
  };
}
