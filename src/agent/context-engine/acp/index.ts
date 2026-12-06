/**
 * acp-kernel 适配器：把 Pi 的 AgentMessage 映射到内核消息，调用内核做上下文治理，
 * 再把结果映射回 Pi 消息。对话轮次默认启用；SDK 近窗口压缩仅作安全网。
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
  rebuildCompressionState,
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
  load(conversationId: string, model?: string, contextWindow?: number): { state: string; contentStore: string } | undefined;
  save(
    conversationId: string, state: string, contentStore: string,
    model?: string, contextWindow?: number, report?: string,
  ): void;
}

export interface AcpEngineOptions {
  conversationId: string;
  model: string;
  contextWindow: number;
  persist?: AcpPersistPort;
  onNotice?: (text: string) => void;
}

/** 同一会话的引擎实例可能同时存在（父轮次、重试、子代理）；按会话串行读改写状态。 */
const acpLocks = new Map<string, Promise<void>>();

async function withAcpLock<T>(id: string, fn: () => T | Promise<T>): Promise<T> {
  const previous = acpLocks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chained = previous.then(() => current);
  acpLocks.set(id, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (acpLocks.get(id) === chained) acpLocks.delete(id);
  }
}

type MessageLike = Record<string, unknown>;
type PartLike = Record<string, unknown>;

interface MappedMessages {
  core: CoreMessage[];
  originals: MessageLike[];
}

/** 宿主兜底折叠的材料：一个可折叠区间、它的 token 估算与折叠前的原文。 */
export interface AcpForceFoldPlan {
  startRef: string;
  endRef: string;
  tokens: number;
  text: string;
}

/** 最近一次管线判定的摘要；只在内存里，供同一轮请求结束后的兜底折叠决策使用。 */
interface AcpLastDecision {
  /** 本次请求的窗口占用比例。 */
  usage: number;
  /** 本次请求开始前，内核还挂着的待处理 nudge（>0 表示上一次提示没有被折叠）。 */
  pendingBefore: number;
  ranges: Array<{ startRef: string; endRef: string; tokens: number }>;
}

/** 窗口占用到这个比例时，即使没有待处理提示也由宿主兜底折叠一次（与内核截断阈值一致）。 */
const forcedFoldUsageFloor = 0.95;
/** 兜底折叠传给宿主的原文上限，避免把整个区间原样塞进摘要请求。 */
const forcedFoldMaxChars = 24_000;

/** 解析内核的 mNNNNN ref；无法解析时返回 undefined。 */
function refNumber(ref: string): number | undefined {
  const match = /^m(\d+)$/.exec(ref);
  return match ? Number(match[1]) : undefined;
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
  private state: CompressionState = createInitialState();
  private contentStore: MessageContentStore = createContentStore();
  private lastCore: CoreMessage[] = [];
  private readonly persist?: AcpPersistPort;
  private readonly conversationId: string;
  private readonly model: string;
  private readonly contextWindow: number;
  private readonly onNotice?: (text: string) => void;
  private pendingSummary: string | undefined;
  private lastDecision: AcpLastDecision | undefined;
  /** 本次请求内是否已经折叠过；兜底每轮最多触发一次，避免重复消耗模型调用。 */
  private foldedThisRequest = false;
  private dirty = false;

  constructor(options: AcpEngineOptions) {
    this.conversationId = options.conversationId;
    this.model = options.model;
    this.contextWindow = options.contextWindow;
    this.config = defaultConfig(options.contextWindow);
    this.persist = options.persist;
    this.onNotice = options.onNotice;
  }

  /** 在会话锁内重新读取状态、执行操作、按需写回；并发实例不会互相覆盖。 */
  private async withState<T>(fn: () => T | Promise<T>): Promise<T> {
    return withAcpLock(this.conversationId, async () => {
      this.reload();
      const result = await fn();
      if (this.dirty) this.save();
      return result;
    });
  }

  private reload(): void {
    this.dirty = false;
    if (!this.persist) return;
    const saved = this.persist.load(this.conversationId, this.model, this.contextWindow);
    try {
      if (!saved) throw new Error("no state");
      const parsed = JSON.parse(saved.state) as CompressionState;
      const store = JSON.parse(saved.contentStore) as MessageContentStore;
      if (!parsed || !Array.isArray(parsed.blocks) || !store?.byHash) throw new Error("invalid state");
      this.state = parsed;
      this.contentStore = store;
    } catch {
      this.state = createInitialState();
      this.contentStore = createContentStore();
    }
  }

  /**
   * 运行内核管线，返回改写后的 Pi 消息。调用方在每轮开始前调用一次，并传入真实 token 数；
   * 省掉 tokenCount 时用保守估算兜底。
   */
  async transform(messages: readonly unknown[], tokenCount?: number): Promise<unknown[]> {
    const mapped = toCoreMessages(messages);
    try {
      return await this.withState(() => {
        // 上一次请求留下的待处理 nudge：内核只在折叠生效或用量明显回落时清零，
        // 所以 >0 就是「提示发过了、模型却没有折叠」的持久信号。
        const pendingBefore = this.state.nudge?.lastNudgeShownTokens ?? 0;
        this.foldedThisRequest = false;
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
        this.lastDecision = {
          usage: result.nudge?.contextUsage ?? 0,
          pendingBefore,
          ranges: (result.nudge?.compressibleRanges ?? []).map((range) => ({
            startRef: range.startRef, endRef: range.endRef, tokens: range.tokens,
          })),
        };
        this.dirty = true;
        if (result.nudge?.shouldInject) this.onNotice?.(renderNudgeText(result.nudge).text);
        return fromCoreMessages(mapped.originals, result.messages, result.nudge);
      });
    } catch (error) {
      console.warn("ACP context transform failed; sending original messages", { error });
      return messages as unknown[];
    }
  }

  /** 派生会话没有压缩状态，用复制来的历史重建块与 ref 映射。 */
  async rebuild(messages: readonly unknown[], tokenCount?: number): Promise<void> {
    const mapped = toCoreMessages(messages);
    await this.withState(() => {
      const counted = tokenCount ?? estimateTokens(mapped.core.map((item) => item.text ?? "").join("\n"));
      const result = rebuildCompressionState(this.state, mapped.core, this.config, {
        countTokens: () => counted,
      });
      this.state = result.state;
      this.lastCore = mapped.core;
      this.dirty = true;
    });
  }

  /** 模型调用 compress 工具后应用折叠；摘要先过脱敏。 */
  async compress(ranges: readonly { startRef: string; endRef: string; summary: string; topic?: string; compressCallId?: string }[]) {
    const safe = ranges.map((range) => ({ ...range, summary: redactSensitiveText(range.summary) }));
    return this.withState(() => {
      const result = this.core.applyCompression({
        ranges: safe, messages: this.lastCore, state: this.state, config: this.config,
      });
      this.state = result.state;
      this.dirty = true;
      if (result.result.blocksCreated > 0) {
        this.pendingSummary = safe.map((range) => range.summary).join("\n\n").slice(0, 8_000);
        this.foldedThisRequest = true;
      }
      return result.result;
    });
  }

  /**
   * 宿主兜底折叠计划：模型没有按提示调用 compress，或窗口已经越线时，
   * 由一个区间连同它的原文交给宿主自己写摘要。不修改状态，不调用模型。
   *
   * 返回 `undefined` 表示本轮不需要兜底：没有待处理提示、用量未越线、
   * 已经没有可折叠区间，或者本次请求内已经折叠过。
   */
  async forceFoldPlan(options: { usageFloor?: number; maxChars?: number } = {}): Promise<AcpForceFoldPlan | undefined> {
    const usageFloor = options.usageFloor ?? forcedFoldUsageFloor;
    const maxChars = options.maxChars ?? forcedFoldMaxChars;
    const decision = this.lastDecision;
    if (!decision || this.foldedThisRequest) return undefined;
    const ignored = decision.pendingBefore > 0;
    if (!ignored && decision.usage < usageFloor) return undefined;
    // 先折最大的区间：一次兜底只处理一段，剩下的留给下一轮的内核判定。
    const range = [...decision.ranges].sort((left, right) => right.tokens - left.tokens)[0];
    if (!range) return undefined;
    const text = this.rangeText(range.startRef, range.endRef).slice(0, maxChars);
    if (!text.trim()) return undefined;
    return { ...range, text };
  }

  /** 按 ref 区间取出当前请求里对应消息的原文，供宿主生成摘要。 */
  private rangeText(startRef: string, endRef: string): string {
    const start = refNumber(startRef);
    const end = refNumber(endRef);
    if (start === undefined || end === undefined) return "";
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    const ids = new Set<string>();
    for (const [ref, id] of Object.entries(this.state.messageRefs?.byRef ?? {})) {
      const value = refNumber(ref);
      if (value === undefined || value < low || value > high) continue;
      ids.add(id);
    }
    // 消息顺序以当前请求为准，不依赖 ref 字典的枚举顺序。
    return this.lastCore
      .filter((message) => ids.has(message.id))
      .map((message) => message.text ?? "")
      .filter((text) => text.trim().length > 0)
      .join("\n\n");
  }

  /** 取走本轮折叠产生的摘要，供会话压缩检查点与滚动摘要复用。 */
  takeSummary(): string | undefined {
    const summary = this.pendingSummary;
    this.pendingSummary = undefined;
    return summary;
  }

  async status(): Promise<string> {
    return this.withState(() => JSON.stringify(
      this.core.status(this.state, this.lastTokenCount(), this.config),
    ));
  }

  /** 只跑判定管线、不改写消息也不落盘，供灰度对比工具使用。 */
  async analyze(messages: readonly unknown[], tokenCount?: number): Promise<{
    contextUsage: number;
    shouldInject: boolean;
    reason: string;
    compressibleTokens: number;
    activeBlocks: number;
    tokensCompressed: number;
  }> {
    const mapped = toCoreMessages(messages);
    return this.withState(() => {
      const counted = tokenCount ?? estimateTokens(mapped.core.map((item) => item.text ?? "").join("\n"));
      const result = this.core.processTurn({
        messages: mapped.core,
        state: this.state,
        config: this.config,
        tokenCount: counted,
        renderTags: "none",
      });
      const decision = result.nudge;
      return {
        contextUsage: decision?.contextUsage ?? 0,
        shouldInject: decision?.shouldInject ?? false,
        reason: decision?.reason ?? "",
        compressibleTokens: decision?.compressibleRanges.reduce((sum, range) => sum + range.tokens, 0) ?? 0,
        activeBlocks: this.core.status(result.state, counted, this.config).activeBlocks,
        tokensCompressed: result.state.stats.tokensCompressed,
      };
    });
  }

  async decompress(blockId: string): Promise<string> {
    return this.withState(() => {
      const block = this.core.decompress(blockId, this.state);
      return block ? `${block.topic ?? block.blockId}:\n${block.summary}` : `Block ${blockId} not found.`;
    });
  }

  async search(query: string, limit: number): Promise<string> {
    return this.withState(() => {
      const hits = this.core.search(query, this.state).slice(0, limit);
      return hits.length === 0
        ? "No matching compressed context."
        : hits.map((block) => `[${block.blockId}] ${block.topic ?? ""}\n${block.summary}`).join("\n\n");
    });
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
        this.model,
        this.contextWindow,
        JSON.stringify(this.core.status(this.state, this.lastTokenCount(), this.config)),
      );
      this.dirty = false;
    } catch (error) {
      console.warn("ACP state could not be persisted", { error });
    }
  }
}

/** 注册 ACP 上下文工具；请求改写由 PiAgent 在每轮开始前完成，只在选择 acp-kernel 引擎时加载。 */
export function createAcpExtension(
  engine: AcpContextEngine,
  onCompress?: (summary: string, tokensCompressed: number) => void,
): (pi: ExtensionAPI) => void {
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
        const applied = await engine.compress(parsed.ranges);
        const summary = engine.takeSummary();
        if (summary && onCompress) onCompress(summary, applied.tokensCompressed);
        return result(applied);
      },
    });
    pi.registerTool({
      name: "acp_status",
      label: "Context status",
      executionMode: "parallel",
      description: "Read-only report of the current compressed context usage and active summary blocks.",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: await engine.status() }], details: {} }),
    });
    pi.registerTool({
      name: "decompress",
      label: "Restore a compressed block",
      executionMode: "parallel",
      description: "Read the summary of a previously compressed block by its block id.",
      parameters: Type.Object({ blockId: Type.String({ minLength: 1 }) }),
      execute: async (_id, params) => ({
        content: [{ type: "text", text: await engine.decompress(params.blockId) }], details: {},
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
        content: [{ type: "text", text: await engine.search(params.query, params.limit ?? 5) }], details: {},
      }),
    });
  };
}
