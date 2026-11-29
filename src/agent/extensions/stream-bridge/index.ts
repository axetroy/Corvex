import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, ThinkingContent } from "@earendil-works/pi-ai";
import { errorMessage } from "../../../errors.js";
import type { ConversationStreamTool, ScheduledTaskCard, ScheduledTaskCardItem } from "../../../model.js";
import { redactModelFacingText } from "../../../redact.js";

/** 工具结果只取 text 片段，避免图片 Base64 之类的大负载进入界面。 */
export function readToolResultText(result: unknown): string | null {
  if (result === undefined || result === null) return null;
  let text = "";
  if (result && typeof result === "object") {
    const content = (result as Record<string, unknown>).content;
    if (Array.isArray(content)) {
      text = content.flatMap((part) => {
        if (!part || typeof part !== "object") return [];
        const item = part as Record<string, unknown>;
        return item.type === "text" && typeof item.text === "string" ? [item.text] : [];
      }).join("\n");
    }
  }
  if (!text) {
    try {
      text = JSON.stringify(result) ?? "";
    } catch {
      text = String(result);
    }
  }
  const safe = redactModelFacingText(text);
  return safe.length > 4_096 ? `${safe.slice(0, 4_096)}…` : safe;
}

/** 工具结果里的 details 是不可信边界数据，逐字段校验后才交给前端渲染。 */
export function parseScheduleCard(value: unknown): ScheduledTaskCard | undefined {
  if (!value || typeof value !== "object") return undefined;
  const envelope = value as Record<string, unknown>;
  if (envelope.type !== "scheduled_task_card") return undefined;
  const card = envelope.card;
  if (!card || typeof card !== "object") return undefined;
  const raw = card as Record<string, unknown>;
  const isItem = (item: unknown): item is ScheduledTaskCardItem => {
    if (!item || typeof item !== "object") return false;
    const value = item as Record<string, unknown>;
    return typeof value.id === "string" && typeof value.prompt === "string" &&
      (value.kind === "once" || value.kind === "cron") && typeof value.cron === "string" &&
      typeof value.runAt === "string" && typeof value.timezone === "string" &&
      typeof value.nextRunAt === "string" && typeof value.status === "string";
  };
  if (raw.type === "created" && isItem(raw.task)) return { type: "created", task: raw.task };
  if (raw.type === "list" && Array.isArray(raw.tasks) && raw.tasks.every(isItem)) {
    return { type: "list", tasks: raw.tasks };
  }
  if (raw.type === "cancelled" && typeof raw.taskId === "string" && typeof raw.found === "boolean") {
    return { type: "cancelled", taskId: raw.taskId, found: raw.found };
  }
  return undefined;
}

/** 助手正文：思考块与工具调用参数不算正文。 */
export function assistantText(message: AssistantMessage): string {
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}

/** 助手思考文本；被安全过滤遮蔽的内容跳过。 */
export function assistantThinking(message: AssistantMessage): string {
  return message.content
    .filter((part): part is ThinkingContent => part.type === "thinking" && !part.redacted)
    .map((part) => part.thinking)
    .join("");
}

type TextUpdate = { reset: boolean; text: string; durationMs?: number };

export interface StreamBridgeOptions {
  onText?: (update: TextUpdate) => void;
  onThinking?: (update: TextUpdate) => void;
  onTool?: (tool: ConversationStreamTool) => void;
  onScheduleCard?: (card: ScheduledTaskCard) => void;
}

const emit = <T>(callback: ((value: T) => void) | undefined, label: string, value: T): void => {
  if (!callback) return;
  try {
    callback(value);
  } catch (error) {
    console.warn(`${label} stream callback failed`, { error: errorMessage(error) });
  }
};

/**
 * 把 SDK 的消息/工具事件桥接到控制台 SSE 流：正文、思考、工具调用与计划卡片。
 * 同一条增量里同时带思考与正文时先推思考，保持「先思考、后回答」的顺序；
 * 思考耗时在 message_end 时作为最后一条增量下发。
 */
export function createStreamBridgeExtension(options: StreamBridgeOptions): (pi: ExtensionAPI) => void {
  let streamedText = "";
  let streamedThinking = "";
  let thinkingStartedAt: number | undefined;
  // SDK 的 tool_execution_end 不带 args，缓存原始对象供展示（稳定序列化由调用方负责）。
  const toolInputs = new Map<string, unknown>();

  return (pi) => {
    pi.on("message_start", (event) => {
      if (event.message.role !== "assistant") return;
      streamedText = "";
      streamedThinking = "";
      thinkingStartedAt = performance.now();
      emit(options.onText, "assistant text", { reset: true, text: "" });
      emit(options.onThinking, "assistant thinking", { reset: true, text: "" });
    });

    pi.on("message_update", (event) => {
      if (event.message.role !== "assistant") return;
      const thinking = assistantThinking(event.message);
      if (thinking !== streamedThinking) {
        streamedThinking = thinking;
        emit(options.onThinking, "assistant thinking", { reset: false, text: thinking });
      }
      const text = assistantText(event.message);
      if (text !== streamedText) {
        streamedText = text;
        emit(options.onText, "assistant text", { reset: false, text });
      }
    });

    pi.on("message_end", (event) => {
      if (event.message.role !== "assistant") return;
      if (streamedThinking.trim()) {
        const durationMs = thinkingStartedAt === undefined
          ? undefined
          : Math.max(0, performance.now() - thinkingStartedAt);
        emit(options.onThinking, "assistant thinking", {
          reset: false, text: streamedThinking, ...(durationMs !== undefined ? { durationMs } : {}),
        });
      }
      thinkingStartedAt = undefined;
    });

    pi.on("tool_execution_start", (event) => {
      toolInputs.set(event.toolCallId, event.args);
      emit(options.onTool, "tool stream", {
        id: event.toolCallId,
        name: event.toolName,
        input: JSON.stringify(event.args) ?? null,
        status: "running",
        durationMs: null,
      });
    });

    pi.on("tool_execution_end", (event) => {
      const args = toolInputs.get(event.toolCallId) ?? null;
      const output = event.isError ? null : readToolResultText(event.result);
      emit(options.onTool, "tool stream", {
        id: event.toolCallId,
        name: event.toolName,
        input: JSON.stringify(args) ?? null,
        status: event.isError ? "failed" : "succeeded",
        durationMs: event.durationMs ?? null,
        ...(output ? { output } : {}),
      });
      if (!event.isError) {
        const card = parseScheduleCard((event.result as { details?: unknown } | undefined)?.details);
        if (card) emit(options.onScheduleCard, "schedule card", card);
      }
      toolInputs.delete(event.toolCallId);
    });
  };
}
