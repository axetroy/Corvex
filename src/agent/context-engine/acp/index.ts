/**
 * acp-kernel 适配器：把 Pi 的 AgentMessage 映射到内核消息，调用内核做上下文治理，
 * 再把结果映射回 Pi 消息。默认不启用；由 `agent.context_engine` 选择。
 *
 * 内核不调用模型、不落盘；摘要由模型通过 compress 工具给出，状态由 AppStore 持久化。
 * 任何内核异常都 fail-open：返回原始消息，绝不因为实验性引擎让对话中断。
 */

import { createHash } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  createContentStore,
  createCore,
  createInitialState,
  defaultConfig,
  parseCompressArgs,
  renderNudgeText,
  type CompressionState,
  type Config,
  type CoreMessage,
  type MessageContentStore,
  type NudgeDecision,
} from "acp-kernel";
import { redactSensitiveText } from "../../../redact.js";
import { estimateTokens } from "../../budget.js";

/** 与 AppStore 的持久化端口；字符串是内核状态的 JSON 序列化结果。 */
export interface AcpPersistPort {
  load(conversationId: string): { state: string; contentStore: string } | undefined;
  save(conversationId: string, state: string, contentStore: string): void;
}

export interface AcpEngineOptions {
  conversationId: string;
  contextWindow: number;
  compactionTriggerPercent?: number;
  persist?: AcpPersistPort;
  onNotice?: (text: string) => void;
}

type MessageLike = Record<string, unknown>;
type PartLike = Record<string, unknown>;

interface MappedMessages {
  core: CoreMessage[];
  originals: MessageLike[];
}

function stableId(index: number, message: MessageLike): string {
  if (typeof message.id === "string" && message.id) return message.id;
  const seed = `${index}:${message.role ?? ""}:${JSON.stringify(message.content ?? "").slice(0, 200)}`;
  return createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => {
    if (!part || typeof part !== "object") return [];
    const item = part as PartLike;
    if (typeof item.text === "string") return [item.text];
    if (typeof item.thinking === "string" && item.redacted !== true) return [item.thinking];
    return [];
  }).join("\n");
}

/** 把 Pi 的消息（含多段 assistant 内容）展开成内核消息，并保留原始引用以便映射回去。 */
export function toCoreMessages(messages: readonly unknown[]): MappedMessages {
  const core: CoreMessage[] = [];
  const originals: MessageLike[] = [];
  messages.forEach((value, index) => {
    if (!value || typeof value !== "object") return;
    const message = value as MessageLike;
    originals.push(message);
    const id = stableId(index, message);
    const role = message.role;
    if (role === "assistant" && typeof message.content === "string") {
      core.push({ id, role: "assistant", contentType: "text", text: message.content });
      return;
    }
    if (role === "assistant" && Array.isArray(message.content)) {
      message.content.forEach((part, partIndex) => {
        const item = part as PartLike;
        if (item?.type === "toolCall") {
          core.push({
            id: `${id}:${partIndex}`, role: "assistant", contentType: "tool-call",
            toolName: typeof item.name === "string" ? item.name : undefined,
            toolCallId: typeof item.id === "string" ? item.id : undefined,
            text: JSON.stringify(item.arguments ?? {}),
          });
        } else {
          core.push({
            id: `${id}:${partIndex}`, role: "assistant",
            contentType: item?.type === "thinking" ? "reasoning" : "text",
            text: contentText([part]),
          });
        }
      });
      return;
    }
    if (role === "toolResult") {
      core.push({
        id, role: "tool", contentType: "tool-result", text: contentText(message.content),
        toolName: typeof message.toolName === "string" ? message.toolName : undefined,
        toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : undefined,
      });
      return;
    }
    if (role === "system" || role === "user") {
      core.push({ id, role, contentType: "text", text: contentText(message.content) });
    }
  });
  return { core, originals };
}

/** 用内核输出重建 Pi 消息：被折叠的消息不再发送，保留的消息只替换文本。 */
export function fromCoreMessages(
  originals: readonly MessageLike[],
  result: readonly CoreMessage[],
  nudge: NudgeDecision | undefined,
): unknown[] {
  const byId = new Map(result.map((message) => [message.id, message]));
  const rebuilt: unknown[] = [];
  originals.forEach((message, index) => {
    // 系统消息承载工具声明与提示词分段，原样透传，不让内核改写。
    if (message.role === "system") {
      rebuilt.push(message);
      return;
    }
    const id = stableId(index, message);
    if (message.role === "assistant" && Array.isArray(message.content)) {
      const parts = message.content.flatMap((part, partIndex) => {
        const mapped = byId.get(`${id}:${partIndex}`);
        if (!mapped) return [];
        const item = part as PartLike;
        if (typeof mapped.text !== "string" || item?.type !== "text") return [part];
        return [{ ...item, text: mapped.text }];
      });
      if (parts.length > 0) rebuilt.push({ ...message, content: parts });
      return;
    }
    const mapped = byId.get(id);
    if (!mapped) return;
    if (message.role === "assistant" && typeof message.content === "string" && typeof mapped.text === "string") {
      rebuilt.push({ ...message, content: mapped.text });
      return;
    }
    if (message.role === "user" && typeof mapped.text === "string") {
      rebuilt.push({ ...message, content: mapped.text });
      return;
    }
    if (message.role === "toolResult" && typeof mapped.text === "string") {
      const first = Array.isArray(message.content) ? message.content[0] : undefined;
      rebuilt.push({
        ...message,
        content: [{ ...(first && typeof first === "object" ? first : {}), type: "text", text: mapped.text }],
      });
      return;
    }
    rebuilt.push(message);
  });
  if (nudge?.shouldInject) {
    rebuilt.push({ role: "user", content: renderNudgeText(nudge).text, timestamp: Date.now() });
  }
  return rebuilt;
}

/** 内核会话引擎：状态与内容缓存由宿主持久化，失败时保持可用。 */
export class AcpContextEngine {
  private readonly core = createCore();
  private readonly config: Config;
  private state: CompressionState;
  private contentStore: MessageContentStore;
  private lastCore: CoreMessage[] = [];
  private readonly persist?: AcpPersistPort;
  private readonly conversationId: string;
  private readonly onNotice?: (text: string) => void;

  constructor(options: AcpEngineOptions) {
    this.conversationId = options.conversationId;
    const percent = Math.max(0.5, Math.min(0.95, (options.compactionTriggerPercent ?? 85) / 100));
    this.config = defaultConfig(options.contextWindow);
    this.config.nudge.maxContextLimitPct = percent;
    this.config.nudge.emergencyThresholdPct = 0.95;
    this.persist = options.persist;
    this.onNotice = options.onNotice;
    const saved = options.persist?.load(options.conversationId);
    try {
      this.state = saved ? JSON.parse(saved.state) as CompressionState : createInitialState();
      this.contentStore = saved ? JSON.parse(saved.contentStore) as MessageContentStore : createContentStore();
      if (!this.state || !Array.isArray(this.state.blocks) || !this.contentStore?.byHash) throw new Error("invalid state");
    } catch {
      this.state = createInitialState();
      this.contentStore = createContentStore();
    }
  }

  /**
   * 运行内核管线，返回改写后的 Pi 消息。调用方在每轮开始前调用一次，并传入真实 token 数；
   * 省掉 tokenCount 时用保守估算兜底。
   */
  transform(messages: readonly unknown[], tokenCount?: number): unknown[] {
    const mapped = toCoreMessages(messages);
    try {
      const counted = tokenCount ?? estimateTokens(mapped.core.map((item) => item.text ?? "").join("\n"));
      const result = this.core.processTurn({
        messages: mapped.core,
        state: this.state,
        config: this.config,
        tokenCount: counted,
        renderTags: "text-only",
        contentStore: this.contentStore,
      });
      this.state = result.state;
      this.contentStore = result.contentStore;
      this.lastCore = result.messages;
      this.save();
      if (result.nudge?.shouldInject) this.onNotice?.(renderNudgeText(result.nudge).text);
      return fromCoreMessages(mapped.originals, result.messages, result.nudge);
    } catch (error) {
      console.warn("ACP context transform failed; sending original messages", { error });
      return messages as unknown[];
    }
  }

  /** 模型调用 compress 工具后应用折叠；摘要先过脱敏。 */
  compress(ranges: readonly { startRef: string; endRef: string; summary: string; topic?: string; compressCallId?: string }[]) {
    const safe = ranges.map((range) => ({ ...range, summary: redactSensitiveText(range.summary) }));
    const result = this.core.applyCompression({
      ranges: safe, messages: this.lastCore, state: this.state, config: this.config,
    });
    this.state = result.state;
    this.save();
    return result.result;
  }

  status(): string {
    const report = this.core.status(this.state, this.lastTokenCount(), this.config);
    return JSON.stringify(report);
  }

  decompress(blockId: string): string {
    const block = this.core.decompress(blockId, this.state);
    return block ? `${block.topic ?? block.blockId}:\n${block.summary}` : `Block ${blockId} not found.`;
  }

  search(query: string, limit: number): string {
    const hits = this.core.search(query, this.state).slice(0, limit);
    return hits.length === 0
      ? "No matching compressed context."
      : hits.map((block) => `[${block.blockId}] ${block.topic ?? ""}\n${block.summary}`).join("\n\n");
  }

  private lastTokenCount(): number {
    return estimateTokens(this.lastCore.map((item) => item.text ?? "").join("\n"));
  }

  private save(): void {
    if (!this.persist) return;
    try {
      this.persist.save(
        this.conversationId,
        JSON.stringify(this.state),
        JSON.stringify(this.contentStore),
      );
    } catch (error) {
      console.warn("ACP state could not be persisted", { error });
    }
  }
}

/** 注册 ACP 上下文工具；请求改写由 PiAgent 在每轮开始前完成，只在选择 acp-kernel 引擎时加载。 */
export function createAcpExtension(engine: AcpContextEngine): (pi: ExtensionAPI) => void {
  const result = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {},
  });
  return (pi) => {
    pi.registerTool({
      name: "compress",
      label: "Compress conversation context",
      executionMode: "sequential",
      description: "Fold a range of conversation messages into a short summary you write yourself. Use the mNNNNN refs shown in the context nudge. Only call this when a compression nudge asks for it; the summary becomes the durable record of the folded messages.",
      parameters: Type.Object({
        topic: Type.Optional(Type.String()),
        content: Type.Optional(Type.Any()),
        startRef: Type.Optional(Type.String()),
        endRef: Type.Optional(Type.String()),
        summary: Type.Optional(Type.String()),
      }),
      execute: async (id, params) => {
        const parsed = parseCompressArgs(params, { callId: id });
        if (parsed.ranges.length === 0) {
          return result({ compressed: false, reason: parsed.diagnostics.kind });
        }
        return result(engine.compress(parsed.ranges));
      },
    });
    pi.registerTool({
      name: "acp_status",
      label: "Context status",
      executionMode: "parallel",
      description: "Read-only report of the current compressed context usage and active summary blocks.",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: engine.status() }], details: {} }),
    });
    pi.registerTool({
      name: "decompress",
      label: "Restore a compressed block",
      executionMode: "parallel",
      description: "Read the summary of a previously compressed block by its block id.",
      parameters: Type.Object({ blockId: Type.String({ minLength: 1 }) }),
      execute: async (_id, params) => ({
        content: [{ type: "text", text: engine.decompress(params.blockId) }], details: {},
      }),
    });
    pi.registerTool({
      name: "search_context",
      label: "Search compressed context",
      executionMode: "parallel",
      description: "Search summaries of compressed context by keyword.",
      parameters: Type.Object({
        query: Type.String({ minLength: 1 }),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
      }),
      execute: async (_id, params) => ({
        content: [{ type: "text", text: engine.search(params.query, params.limit ?? 5) }], details: {},
      }),
    });
  };
}
