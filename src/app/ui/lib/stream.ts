import { isConversationTurnStatus } from "../../../model.js";
import type { ConversationProgress, ConversationStreamContext, ConversationStreamTool, ConversationTurnStatus } from "../../../model.js";
import type { ConversationStreamEvent, ScheduledTaskCard } from "./types.js";

/**
 * 解析一段 SSE 缓冲，返回已完整的事件与尚未收到空行的剩余文本。
 *
 * 只关心 `data:` 行：心跳等注释帧直接丢弃；单帧 JSON 损坏时跳过而不抛错，
 * 否则一条坏数据就会让整段对话流中断、界面退回轮询。
 */
export function parseSseFrames(buffer: string): {
  events: ConversationStreamEvent[];
  rest: string;
} {
  const normalized = buffer.replaceAll("\r\n", "\n");
  const events: ConversationStreamEvent[] = [];
  let rest = normalized;
  while (true) {
    const separator = rest.indexOf("\n\n");
    if (separator < 0) break;
    const frame = rest.slice(0, separator);
    rest = rest.slice(separator + 2);
    const data = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const event = parsed as Record<string, unknown>;
    if (
      (event.type === "text" || event.type === "thinking") &&
      typeof event.text === "string" &&
      typeof event.reset === "boolean"
    ) {
      events.push({
        type: event.type,
        reset: event.reset,
        text: event.text,
        ...(event.type === "thinking" && typeof event.durationMs === "number"
          ? { durationMs: event.durationMs }
          : {}),
      });
    } else if (event.type === "exec" && typeof event.execId === "string" && typeof event.chunk === "string" && (event.stream === "stdout" || event.stream === "stderr")) {
      events.push({
        type: "exec",
        execId: event.execId,
        stream: event.stream,
        chunk: event.chunk,
        ...(typeof event.done === "boolean" ? { done: event.done } : {}),
        ...(typeof event.exitCode === "number" || event.exitCode === null ? { exitCode: event.exitCode } : {}),
        ...(typeof event.aborted === "boolean" ? { aborted: event.aborted } : {}),
        ...(typeof event.reason === "string" ? { reason: event.reason } : {}),
        ...(typeof event.truncated === "boolean" ? { truncated: event.truncated } : {}),
      });
    } else if (event.type === "interjection" && typeof event.turnId === "string" &&
      (event.status === "queued" || event.status === "delivered")) {
      events.push({
        type: "interjection",
        turnId: event.turnId,
        status: event.status,
        text: typeof event.text === "string" ? event.text : "",
      });
    } else if (event.type === "queue" && Number.isSafeInteger(event.count) && (event.count as number) >= 0) {
      // 排队数量变化由服务端主动推送；不解析就只能等 3 秒轮询，点「排队」后短时间无反馈。
      events.push({ type: "queue", count: event.count as number });
    } else if (event.type === "scheduled_task_card" && event.card && typeof event.card === "object" && !Array.isArray(event.card)) {
      // 服务端已逐字段校验，这里只做基本形状守卫，避免坏帧打断开流。
      events.push({ type: "scheduled_task_card", card: event.card as unknown as ScheduledTaskCard });
    } else if (event.type === "context" && event.context && typeof event.context === "object" && !Array.isArray(event.context)) {
      const context = event.context as Record<string, unknown>;
      if (typeof context.id === "string" && typeof context.text === "string") {
        events.push({ type: "context", context: context as unknown as ConversationStreamContext });
      }
    } else if (event.type === "progress" && event.progress && typeof event.progress === "object" && !Array.isArray(event.progress)) {
      const progress = event.progress as Record<string, unknown>;
      if (
        typeof progress.id === "string" && typeof progress.round === "number" &&
        typeof progress.toolCalls === "number" && typeof progress.outputTokens === "number" &&
        typeof progress.elapsedMs === "number"
      ) {
        events.push({ type: "progress", progress: progress as unknown as ConversationProgress });
      }
    } else if (event.type === "deadline" && event.deadline && typeof event.deadline === "object" && !Array.isArray(event.deadline)) {
      const deadline = event.deadline as Record<string, unknown>;
      if (
        typeof deadline.id === "string" && typeof deadline.limitMs === "number" &&
        typeof deadline.remainingMs === "number"
      ) {
        events.push({
          type: "deadline",
          deadline: deadline as unknown as Extract<ConversationStreamEvent, { type: "deadline" }>["deadline"],
        });
      }
    } else if (event.type === "checkpoint" && event.checkpoint && typeof event.checkpoint === "object" && !Array.isArray(event.checkpoint)) {
      const checkpoint = event.checkpoint as Record<string, unknown>;
      if (typeof checkpoint.id === "string" && typeof checkpoint.at === "string") {
        events.push({
          type: "checkpoint",
          checkpoint: checkpoint as unknown as Extract<ConversationStreamEvent, { type: "checkpoint" }>["checkpoint"],
        });
      }
    } else if (event.type === "subagent" && event.subagent && typeof event.subagent === "object" && !Array.isArray(event.subagent)) {
      const item = event.subagent as Record<string, unknown>;
      if (
        typeof item.id === "string" && typeof item.turnId === "string" && typeof item.name === "string" && typeof item.task === "string" &&
        (item.status === "running" || item.status === "completed" || item.status === "failed" || item.status === "cancelled")
      ) {
        const steps = Array.isArray(item.steps)
          ? item.steps.filter((step): step is Record<string, unknown> =>
              Boolean(step) && typeof step === "object" && !Array.isArray(step) &&
              typeof step.id === "string" && typeof step.text === "string" &&
              (step.kind === "tool" || step.kind === "text" || step.kind === "steer"))
          : [];
        const valid: Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"] = {
          id: item.id,
          turnId: item.turnId,
          name: item.name,
          status: item.status,
          task: item.task,
          steps: steps as unknown as Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"]["steps"],
        };
        if (typeof item.result === "string") valid.result = item.result;
        if (typeof item.error === "string") valid.error = item.error;
        if (typeof item.durationMs === "number") valid.durationMs = item.durationMs;
        events.push({ type: "subagent", subagent: valid });
      }
    } else if (event.type === "tool" && event.tool && typeof event.tool === "object" && !Array.isArray(event.tool)) {
      const tool = event.tool as Record<string, unknown>;
      if (
        typeof tool.id === "string" &&
        typeof tool.name === "string" &&
        (tool.status === "running" || tool.status === "succeeded" || tool.status === "failed")
      ) {
        events.push({
          type: "tool",
          tool: {
            id: tool.id,
            name: tool.name,
            input: typeof tool.input === "string" ? tool.input : null,
            status: tool.status as ConversationStreamTool["status"],
            durationMs: typeof tool.durationMs === "number" ? tool.durationMs : null,
            ...(typeof tool.output === "string" ? { output: tool.output } : {}),
          },
        });
      }
    } else if (event.type === "done" && typeof event.status === "string" && isConversationTurnStatus(event.status)) {
      events.push({
        type: "done",
        status: event.status,
        ...(typeof event.error === "string" ? { error: event.error } : {}),
      });
    }
  }
  return { events, rest };
}

export interface ConversationStreamHandlers {
  /** 当前轮已累计的正文；`reset` 为真时表示模型开始了新一轮输出。 */
  onText: (text: string, reset: boolean) => void;
  /** 当前轮已累计的思考过程，语义与 `onText` 相同。 */
  onThinking?: (text: string, reset: boolean, durationMs?: number) => void;
  /** 工具开始/结束事件，按发生顺序与思考事件交替出现。 */
  onTool?: (tool: ConversationStreamTool) => void;
  /** 命令输出增量与终态，供终端逐段追加。 */
  onExec?: (event: Extract<ConversationStreamEvent, { type: "exec" }>) => void;
  /** 上下文压缩/裁剪通知；同一 id 的后续事件替换前面的提示。 */
  onContext?: (context: ConversationStreamContext) => void;
  /** 子代理生命周期；同一 id 的后续事件替换前面的展示。 */
  onSubagent?: (subagent: Extract<ConversationStreamEvent, { type: "subagent" }>["subagent"]) => void;
  /** 长任务进度快照；同一 id 的后续事件替换前面的展示。 */
  onProgress?: (progress: ConversationProgress) => void;
  /** 无进展剩余时间；活动续期后重新变大。 */
  onDeadline?: (deadline: Extract<ConversationStreamEvent, { type: "deadline" }>["deadline"]) => void;
  /** 可续跑检查点已落盘。 */
  onCheckpoint?: (checkpoint: Extract<ConversationStreamEvent, { type: "checkpoint" }>["checkpoint"]) => void;
  /** 插话状态：queued=已接收等模型处理，delivered=已进入模型上下文；同时触发详情刷新显示气泡。 */
  onInterjection?: (turnId: string, status: "queued" | "delivered", text: string) => void;
  /** 计划任务工具的结构化结果，供对话里渲染可跳转卡片。 */
  onScheduledTaskCard?: (card: ScheduledTaskCard) => void;
  /** 排队补充消息发生变化，携带当前数量。 */
  onQueue?: (count: number) => void;
  /** 轮次结束；服务端保证只发送一次。 */
  onDone: (status: ConversationTurnStatus, error?: string) => void;
}

/**
 * 订阅一轮对话的流式正文，直到收到 done 或连接中断。
 *
 * 与 `EventSource` 不同这里用 `fetch` 读取响应体：控制台的 Basic 鉴权由浏览器在
 * 同源请求上自动带上，而 `EventSource` 无法自定义该请求。调用方负责传入
 * `AbortSignal`，离开页面或切换轮次时中止读取。
 */
export async function streamConversationTurn(
  conversationId: string,
  turnId: string,
  handlers: ConversationStreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(
    `/api/ops/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/stream`,
    {
      headers: { accept: "text/event-stream" },
      cache: "no-store",
      signal,
    },
  );
  if (!response.ok || !response.body) {
    throw new Error(`conversation stream returned HTTP ${response.status}`);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const parsed = parseSseFrames(buffer + value);
      buffer = parsed.rest;
      for (const event of parsed.events) {
        if (event.type === "text") {
          handlers.onText(event.text, event.reset);
        } else if (event.type === "thinking") {
          handlers.onThinking?.(event.text, event.reset, event.durationMs);
        } else if (event.type === "tool") {
          handlers.onTool?.(event.tool);
        } else if (event.type === "exec") {
          handlers.onExec?.(event);
        } else if (event.type === "context") {
          handlers.onContext?.(event.context);
        } else if (event.type === "subagent") {
          handlers.onSubagent?.(event.subagent);
        } else if (event.type === "progress") {
          handlers.onProgress?.(event.progress);
        } else if (event.type === "deadline") {
          handlers.onDeadline?.(event.deadline);
        } else if (event.type === "checkpoint") {
          handlers.onCheckpoint?.(event.checkpoint);
        } else if (event.type === "scheduled_task_card") {
          handlers.onScheduledTaskCard?.(event.card);
        } else if (event.type === "interjection") {
          handlers.onInterjection?.(event.turnId, event.status, event.text);
        } else if (event.type === "queue") {
          handlers.onQueue?.(event.count);
        } else {
          handlers.onDone(event.status, event.error);
          await reader.cancel().catch(() => undefined);
          return;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
