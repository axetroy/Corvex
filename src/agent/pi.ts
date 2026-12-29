import { Agent as UndiciAgent, fetch as undiciFetch } from "undici";
import { join, resolve } from "node:path";
import { mkdir, realpath } from "node:fs/promises";
import { generateSummaryWithUsage } from "@earendil-works/pi-coding-agent";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type FileEntry,
} from "@earendil-works/pi-coding-agent";
import { createProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { AssistantMessageEvent, AssistantMessage, StreamOptions, UserMessage } from "@earendil-works/pi-ai";
import type { CorvexConfig } from "../config/config.js";
import { errorMessage } from "../errors.js";
import type { ConversationStreamContext, TraceEntry, TraceKind, TraceScope, ThinkingLevel } from "../model.js";
import type { AppStore } from "../store.js";
import { callAsyncHook, type CorvexHooks } from "../app/hooks.js";


import type { GitManager } from "../git/manager.js";
import { estimateTokens, isContextOverflowError, nextOverflowRetryContextWindow } from "./budget.js";
import { AcpContextEngine, createAcpExtension } from "./context-engine/acp/index.js";
import { getAgentToolAccess } from "./tool-access.js";
import { createToolCatalogExtension } from "./extensions/tool-catalog/index.js";
import { createStreamBridgeExtension } from "./extensions/stream-bridge/index.js";
import { createTaskObserveExtension } from "./extensions/task-observe/index.js";
import { createToolLoopExtension } from "./extensions/tool-loop/index.js";
import { createDateTimeExtension } from "./extensions/datetime/index.js";
import { timeoutAfter, TimeoutError, type TimeoutHandle } from "./timeout.js";
import { buildSkillCatalogSection, createSkillExtension } from "./extensions/skill/index.js";
import { createFollowupsExtension } from "./extensions/followups/index.js";
import { createClaimVerificationExtension } from "./extensions/claim-verification/index.js";
import { createGoalValidationExtension } from "./extensions/goal-validation/index.js";
import { createContinuationExtension } from "./extensions/continuation/index.js";
import { createIncrementalCheckpointExtension } from "./extensions/checkpoint/index.js";
import { createTaskStateExtension } from "./extensions/task-state/index.js";
import { createBackgroundNotifyExtension } from "./extensions/background-notify/index.js";
import { buildLlmRetryNotice, resolveSdkRetrySettings } from "./llm-retry.js";
import { createConversationTitleExtension } from "./extensions/conversation-title/index.js";
import { redactModelFacingText, redactSensitiveText } from "../redact.js";
import { createProjectGuidanceExtension } from "./extensions/project-guidance/index.js";
import { contextNoticeText, projectGuidanceNoticeText, responseWaitNoticeText } from "./context-notice.js";
import { createPlanExtension } from "./extensions/plan/index.js";
import { createGoalExtension } from "./extensions/goal/index.js";
import { createSubagentExtension, filterSubagentTools } from "./extensions/subagent/index.js";
import { createScheduledTaskExtension } from "./extensions/scheduled-task/index.js";
import { createTurnToolsExtension } from "./extensions/turn-tools/index.js";
import { createFsWriteExtension } from "./fs/index.js";
import { createGitLabExtension } from "./extensions/gitlab/index.js";
import { createGitExtension } from "./extensions/git/index.js";
import type { GitLabClient } from "../gitlab/client.js";
import { buildContextSnapshot, createContextExtension, messagesToText } from "./extensions/context/index.js";
import { createProviderTokenCounter } from "./token-counter.js";
import { domainSummaryInstructions } from "./domain-summary.js";
import { boundSessionEntries, stripImageContent, type SessionEntryLike } from "./session-persistence.js";
import { BudgetExhaustedError, createTaskBudgetState, type BudgetExhaustedReason } from "./task-budget.js";
import { LocalExecutionBackend } from "./execution/local.js";
import { SandboxExecutionBackend } from "./execution/sandbox.js";
import type { ExecutionBackend, ExecutionResult } from "./execution/types.js";
import { createExecutionExtension, previewCommand, type ExecDelta } from "./extensions/execution/index.js";
import { DetachedJobStore } from "./execution/detached.js";
import type { ContextSnapshot } from "./extensions/context/index.js";
import { createFsReadExtension } from "./fs/index.js";
import { assignSkillLabels, type ReadRoot } from "./fs/virtual-path.js";
import { createImageViewExtension } from "./extensions/image-view/index.js";
import { imageUploadMaxBytes } from "../upload-constants.js";
import {
  createToolResultBudgetExtension,
  resolveCompactionKeepRecentTokens,
  resolveCompactionReserveTokens,
  resolveTurnToolResultBytes,
} from "./extensions/tool-budget/index.js";
import { createWebReadExtension } from "./extensions/web-read/index.js";
import { createWebDownloadExtension } from "./extensions/web-download/index.js";
import { createWebSearchExtension } from "./extensions/web-search/index.js";


import type { ModelRequest, ModelResponse, SteerChannel, SteerStatus, TraceContext } from "./pi-types.js";
export type { ModelRequest, ModelResponse, SteerChannel, SteerDisposition, SteerStatus, TraceContext } from "./pi-types.js";
export { getAgentToolAccess } from "./tool-access.js";

/** 128K-token 窗口下的保守请求字节下限；窗口更大时由 `resolveMaxPromptBytes` 放大。 */
export const maxAgentPromptBytes = 96 << 10;
/** 初始请求正文的字节上限，低于总提示词上限以给 system 提示留出空间。 */
export const maxAgentUserPromptBytes = 80 << 10;
/** 估算用的固定开销：system 提示、工具定义与消息框架。 */
const framingOverheadTokens = 2_000;
/** 持久化会话条目的字节上限；超过后跳过写入，避免把 SQLite 撑爆。 */
// 长任务的真实 tool_use/tool_result 链很容易超过 4 MiB；提升到 16 MiB，
// 仍由 boundSessionEntries 有界裁剪，避免把 SQLite 撑爆。
const maxPersistedSessionBytes = 16 << 20;

/** 空正文重试时逐级降低思考等级，直到 off（返回 undefined 表示无法再降）。 */
export function lowerThinkingLevel(level: string): ThinkingLevel | undefined {
  const order: readonly ThinkingLevel[] = ["max", "xhigh", "high", "medium", "low", "minimal", "off"];
  const index = order.indexOf(level as ThinkingLevel);
  if (index < 0 || index >= order.length - 1) return undefined;
  return order[index + 1];
}

/**
 * 思考预算：给每级思考设一个上界，且不超过输出预算减去答案保留空间。
 * 自部署 OpenAI 兼容端点未必支持预算字段，但 SDK 会用它在本地约束可选字段；
 * 真正的兜底仍是空正文降级重试。
 */
export function resolveThinkingBudgets(maxOutputTokens: number): Record<string, number> {
  const ceiling = Math.max(0, maxOutputTokens - 1_024);
  const budgets: Record<string, number> = {
    minimal: Math.min(1_024, ceiling),
    low: Math.min(2_048, ceiling),
    medium: Math.min(4_096, ceiling),
    high: Math.min(8_192, ceiling),
  };
  return Object.fromEntries(Object.entries(budgets).filter(([, value]) => value > 0));
}

/**
 * 模型思考把输出预算吃光、没有产出任何正文时的专用错误。
 * 仅在尚未执行任何工具时上层才据此降级思考等级重试；已执行工具则直接判失败，避免重放外部写入。
 */
export class EmptyCompletionError extends Error {
  /** 固定错误文案，便于上层按类型判断是否降级思考等级重试。 */
  constructor() {
    super("Pi returned an empty completion");
    this.name = "EmptyCompletionError";
  }
}

/** 解析持久化的 Pi 会话条目；格式异常或超限时按「无会话」处理，不阻断新一轮。 */
function restoreSessionEntries(raw: string | undefined, stale = false): FileEntry[] | undefined {
  if (!raw || Buffer.byteLength(raw) > maxPersistedSessionBytes) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    if (!parsed.every((entry) => entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).type === "string")) {
      return undefined;
    }
    if (parsed[0]?.type !== "session") return undefined;
    // 旧会话的 system 条目带着当时的工具目录与提示词；代码升级后会误导模型。
    // 本轮始终用当前 systemPrompt + 工具目录重建，故恢复时不保留历史 system 条目。
    const usable = (parsed as FileEntry[]).filter((entry) => {
      const message = (entry as { message?: { role?: string } }).message;
      if (entry.type === "message" && message?.role === "system") return false;
      // 基线已前进：旧 toolResult 描述的是另一个提交的文件状态，不能当当前观察。
      if (stale && entry.type === "message" && message?.role === "toolResult") return false;
      return true;
    });
    return usable;
  } catch {
    return undefined;
  }
}

/**
 * 单次请求的输入字节上限：由上下文窗口推导，而不是固定 96 KiB。
 *
 * 长任务的历史与工具输出会持续增长；固定上限会让合法请求在出站前就被拒。这里按窗口
 * 推导字节预算（chars/4 估算），窗口越大允许的提示词越多，真正超限时仍由 SDK 压缩与
 * 服务端超限重试兜底。
 */
export function resolveMaxPromptBytes(
  config: Pick<CorvexConfig["agent"], "contextWindow" | "maxOutputTokens">,
): number {
  const inputTokens = config.contextWindow - config.maxOutputTokens - framingOverheadTokens;
  if (!Number.isFinite(inputTokens)) return maxAgentPromptBytes;
  return Math.max(maxAgentPromptBytes, Math.max(1_024, inputTokens) * 4);
}

/** 把配置的历史消息转换为 SDK 的会话条目，用于在 prompt 之前注入上下文。 */
function seedHistoryMessages(
  history: readonly { role: "user" | "assistant"; content: string }[],
  providerId: string,
  model: string,
): (UserMessage | AssistantMessage)[] {
  return history.map((message) => message.role === "user"
    ? {
        role: "user" as const,
        content: [{ type: "text" as const, text: message.content }],
        timestamp: Date.now(),
      }
    : {
        role: "assistant" as const,
        content: [{ type: "text" as const, text: message.content }],
        api: "openai-completions" as const,
        provider: providerId,
        model,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        stopReason: "stop" as const,
        timestamp: Date.now(),
      });
}

/** 创建一个与模型会话生命周期解耦的插话通道。 */
export function createSteerChannel(): SteerChannel {
  let deliver: ((text: string) => Promise<"handled" | "queued">) | undefined;
  let closed = false;
  const buffered: string[] = [];
  const sent: string[] = [];
  /** 已经通知过 delivered 的条数，避免 SDK 重复 queue_update 时反复提示。 */
  let deliveredNotified = 0;
  const statusListeners: Array<(status: SteerStatus) => void> = [];
  const notify = (status: SteerStatus) => {
    if (closed) return;
    for (const listener of statusListeners) {
      try { listener(status); } catch { /* 通知失败不影响投递 */ }
    }
  };
  const deliverText = (steer: (text: string) => Promise<"handled" | "queued">, text: string) => {
    sent.push(text);
    notify("queued");
    return steer(text);
  };
  return {
    /** 绑定会话就绪后的投递函数，并立即排空此前缓冲的插话。 */
    bind(steer) {
      if (closed) return;
      deliver = steer;
      const pending = buffered.splice(0);
      for (const text of pending) {
        void deliverText(steer, text).catch((error: unknown) => {
          console.warn("buffered steer could not be delivered", { error: errorMessage(error) });
        });
      }
    },
    /** 投递一条插话；未就绪时缓冲，已结束时返回 unavailable。 */
    async send(text) {
      if (closed) return "unavailable";
      if (!deliver) {
        buffered.push(text);
        notify("queued");
        return "buffered";
      }
      try {
        const result = await deliver(text);
        sent.push(text);
        notify("queued");
        return result;
      } catch {
        return "unavailable";
      }
    },
    /** 关闭通道并返回尚未投递的缓冲，交给上层降级为排队消息。 */
    close() {
      closed = true;
      deliver = undefined;
      const undelivered = [...buffered];
      buffered.length = 0;
      statusListeners.length = 0;
      return undelivered;
    },
    /** 返回已投递的文本，供上下文超限重试时重新注入新会话。 */
    delivered() {
      return sent;
    },
    /** 注册插话状态监听：排队等待工具轮结束，送达表示已进入模型上下文。 */
    onStatus(listener) {
      statusListeners.push(listener);
    },
    /** 由 SDK 队列变化驱动：文本离开 steering 队列即视为已送达，按新增条数通知。 */
    markDelivered(pendingSteering) {
      // SDK 从 steering 队列移除的文本 = 已被模型消费；按新增条数通知，避免重复提示。
      const remaining = sent.filter((text) => pendingSteering.includes(text));
      const newlyDelivered = sent.length - remaining.length - deliveredNotified;
      if (newlyDelivered > 0) {
        deliveredNotified += newlyDelivered;
        notify("delivered");
      }
      return newlyDelivered;
    },
  };
}

/**
 * 判断一次流式事件是否已经产出可见内容（正文、思考或工具调用）。
 * 空正文重试据此区分「模型什么都没生成」与「生成后才失败」，避免重放已执行的工具。
 */
function hasGeneratedOutput(event: AssistantMessageEvent): boolean {
  if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta") {
    return event.delta.length > 0;
  }
  if (event.type !== "text_start" && event.type !== "thinking_start" && event.type !== "toolcall_start") {
    return false;
  }
  const content = event.partial.content[event.contentIndex];
  if (content?.type === "text") return content.text.length > 0;
  if (content?.type === "thinking") return content.thinking.length > 0;
  if (content?.type === "toolCall") return content.name.length > 0 || Object.keys(content.arguments).length > 0;
  return false;
}

/**
 * 模型调用封装：每次请求创建独立的 Pi 会话，注入受限工具与扩展，
 * 负责提示词预算、超限/空正文重试、轨迹记录、每日额度与会话状态持久化。
 * 存储与 GitLab 客户端都是可选依赖，便于在测试里只提供必要能力。
 */
export class PiAgent {
  /**
   * @param config 全局配置，每次请求可传入覆盖值用于重试降级。
   * @param store 可选的持久化存储，用于轨迹、额度与会话条目。
   * @param git 可选的 Git 只读能力，供 grep / diff 扩展使用。
   * @param gitlab 可选的 GitLab 客户端，未传时回退到请求级客户端。
   * @param hooks 可选的生命周期钩子，用于指标与插件扩展。
   */
  constructor(
    private readonly config: CorvexConfig,
    private readonly store?: AppStore,
    private readonly git?: Pick<GitManager, "grep" | "getWorkspaceDiff">,
    private readonly gitlab?: GitLabClient,
    private readonly hooks?: CorvexHooks,
  ) {}

  /** 读取指定轮次与尝试的轨迹条目；没有存储时返回空数组。 */
  getTraceEntries(scope: TraceScope, attempt: number): TraceEntry[] {
    return this.store?.getTraceEntries(scope, attempt) ?? [];
  }

  /**
   * 执行一次完整模型请求：校验提示词与字节预算、预留每日额度、创建会话并运行循环，
   * 遇到上下文超限或空正文时按策略降级重试。失败不重试外部写入已发生的轮次。
   */
  async generate(
    request: ModelRequest,
    workingDirectory: string,
    signal?: AbortSignal,
    trace?: TraceContext,
  ): Promise<ModelResponse> {
    if (this.hooks) await callAsyncHook(this.hooks.agentBeforeModel, request);
    if (!request.systemPrompt.trim() || !request.userPrompt.trim()) {
      throw new Error("system and user prompts are required");
    }
    const promptBytes = Buffer.byteLength(request.systemPrompt) + Buffer.byteLength(request.userPrompt) +
      (request.history ?? []).reduce((sum, message) => sum + Buffer.byteLength(message.content), 0) +
      (request.images ?? []).reduce((sum, image) => sum + image.data.length, 0);
    const promptByteLimit = resolveMaxPromptBytes(this.config.agent);
    if (promptBytes > promptByteLimit) {
      throw new Error(`agent prompt exceeds the ${promptByteLimit}-byte request budget`);
    }
    // 以提示词字节数加最大输出量预留预算，避免并发请求突破每日上限。
    const reservedTokens = promptBytes + this.config.agent.maxOutputTokens;
    const budgetDay =
      this.config.agent.dailyTokenBudget > 0
        ? this.store?.reserveModelTokens(this.config.agent.dailyTokenBudget, reservedTokens)
        : undefined;
    if (this.config.agent.dailyTokenBudget > 0 && !this.store) {
      throw new Error("daily model token budget requires a persistent task store");
    }
    // 费用硬顶：provider 未上报费用时按配置的 token 单价估算，按 UTC 日预留与结算。
    const estimatedInputTokens = Math.ceil(promptBytes / 4);
    const estimatedCostUsd =
      (estimatedInputTokens / 1e6) * this.config.agent.costPerMillionInputUsd +
      (this.config.agent.maxOutputTokens / 1e6) * this.config.agent.costPerMillionOutputUsd;
    const costDay =
      this.config.agent.maxCostUsd > 0 && estimatedCostUsd > 0 && this.store
        ? this.store.reserveModelCost(this.config.agent.maxCostUsd, estimatedCostUsd)
        : undefined;

    let response: ModelResponse | undefined;
    let reasoningRetried = false;
    // 一旦本轮执行过工具就可能已发生外部写入；此时任何失败都不允许整体重试。
    let toolsExecuted = false;
    const markToolExecuted = () => { toolsExecuted = true; };
    // 空闲超时在每次模型活动时续期；墙钟硬顶不续期，防止长任务无限延长。
    const sessionTimer = timeoutAfter(this.config.agent.sessionTimeout, "agent session");
    const wallTimeoutMs = this.config.agent.sessionMaxWallTime ?? 0;
    const wallTimer = wallTimeoutMs > 0 ? timeoutAfter(wallTimeoutMs, "agent session wall time") : undefined;
    const refreshSessionTimer = () => sessionTimer.refresh();
    const maxOverflowRetries = Math.max(0, Math.min(3, this.config.agent.overflowRetryAttempts ?? 2));
    let overflowAttempt = 0;
    let effectiveWindow = this.config.agent.contextWindow;
    let retryRequest = request;
    let retryConfig = this.config;
    try {
      const sessionSignal = signal
        ? AbortSignal.any(wallTimer
          ? [signal, sessionTimer.signal, wallTimer.signal]
          : [signal, sessionTimer.signal])
        : AbortSignal.any(wallTimer
          ? [sessionTimer.signal, wallTimer.signal]
          : [sessionTimer.signal]);
      while (response === undefined) {
        const retried = overflowAttempt > 0 || reasoningRetried;
        const currentRequest = retried ? retryRequest : request;
        const currentConfig = retried ? retryConfig : this.config;
        try {
          response = await this.runSession(
            currentRequest, workingDirectory, sessionSignal, trace, currentConfig,
            markToolExecuted, retried, refreshSessionTimer,
          );
        } catch (error) {
          // 推理把输出预算吃光时模型没有产出正文，降级思考等级重试一次。
          if (!signal?.aborted && !toolsExecuted && !reasoningRetried && error instanceof EmptyCompletionError) {
            const lowered = lowerThinkingLevel(currentConfig.agent.thinkingLevel);
            if (!lowered || lowered === currentConfig.agent.thinkingLevel) throw error;
            reasoningRetried = true;
            retryConfig = structuredClone(currentConfig);
            retryConfig.agent.thinkingLevel = lowered;
            retryRequest = currentRequest;
            try {
              request.onContextDelta?.({
                id: `context-reason-retry-${Date.now()}`,
                text: (request.responseLanguage ?? this.config.agent.responseLanguage) === "zh-CN"
                  ? `模型把输出预算用于思考、没有产出正文，正在降低思考等级（${lowered}）重试。`
                  : `The model spent its output budget on reasoning without producing an answer; retrying at lower thinking level (${lowered}).`,
              });
            } catch (noticeError) {
              console.warn("reasoning retry notice failed", { error: errorMessage(noticeError) });
            }
            console.warn("empty completion after reasoning; retrying at lower thinking level", {
              taskType: request.taskType,
              from: currentConfig.agent.thinkingLevel,
              to: lowered,
            });
            continue;
          }
          // 超窗：逐级收缩窗口重试。摘要与工具证据已在 userPrompt 中，只需补回
          // 最近几轮历史与运行中插话，避免长任务在最脆弱的时刻失忆。
          if (!signal?.aborted && !toolsExecuted && !reasoningRetried &&
            overflowAttempt < maxOverflowRetries && isContextOverflowError(errorMessage(error))) {
            overflowAttempt += 1;
            const nextWindow = nextOverflowRetryContextWindow(effectiveWindow);
            effectiveWindow = nextWindow;
            // 自动调优只影响本次会话的有效窗口，不写回模型目录、不改全局配置。
            const tuneEnabled = currentConfig.agent.autoContextTune !== false;
            retryConfig = structuredClone(currentConfig);
            if (tuneEnabled && nextWindow < retryConfig.agent.contextWindow) {
              retryConfig.agent.contextWindow = nextWindow;
              if (retryConfig.agent.maxInputTokens >= nextWindow) retryConfig.agent.maxInputTokens = 0;
              if (retryConfig.agent.historyTokenBudget > nextWindow) retryConfig.agent.historyTokenBudget = nextWindow;
              console.warn("context window reduced for this session retry", {
                from: currentConfig.agent.contextWindow, to: nextWindow, attempt: overflowAttempt,
              });
            }
            try {
              request.onContextDelta?.({
                id: `context-trim-${Date.now()}-${overflowAttempt}`,
                text: contextNoticeText(request.responseLanguage ?? this.config.agent.responseLanguage, "trim"),
              });
            } catch (noticeError) {
              console.warn("context stream callback failed", { error: errorMessage(noticeError) });
            }
            if (trace) {
              const trimBefore = buildContextSnapshot(currentRequest.history ?? [], undefined);
              const trimTrace = this.startTrace(trace, "context", "context.trim", "", null, {
                input: JSON.stringify({ reason: "overflow", attempt: overflowAttempt, nextWindow, before: trimBefore }),
              });
              if (trimTrace !== undefined) {
                this.finishTrace(trimTrace, "succeeded", 0, undefined, undefined, undefined,
                  JSON.stringify({ nextWindow, retainedHistory: true }));
              }
            }
            const steered = currentRequest.steer?.delivered() ?? [];
            const recent = (currentRequest.history ?? []).slice(-6);
            const history = [...recent, ...steered.map((content) => ({ role: "user" as const, content }))];
            retryRequest = history.length > 0 ? { ...currentRequest, history } : currentRequest;
            console.warn("model request exceeded the context window; retrying with a smaller window", {
              taskType: request.taskType,
              attempt: overflowAttempt,
              retainedHistory: history.length,
              nextWindow,
            });
            continue;
          }
          // 瞬时模型错误由 Pi SDK 的 retry 设置在 agent run 内统一处理，这里不再另起循环。
          throw error;
        }
      }
    } catch (error) {
      if (budgetDay) {
        try {
          // 请求失败时用预留量结算，避免因无法确认服务端是否已计费而释放预算。
          this.store!.settleModelTokens(budgetDay, reservedTokens, reservedTokens);
        } catch (settlementError) {
          throw new AggregateError(
            [error, settlementError],
            "Pi request failed and daily model token budget settlement also failed",
            { cause: settlementError },
          );
        }
      }
      if (costDay) {
        try {
          this.store!.settleModelCost(costDay, estimatedCostUsd, estimatedCostUsd);
        } catch {
          // 费用结算失败不能掩盖原始错误。
        }
      }
      throw new Error(`Pi agent run failed: ${errorMessage(error)}`, {
        cause: error,
      });
    } finally {
      sessionTimer.dispose();
      wallTimer?.dispose();
    }
    if (!response) throw new Error("Pi request produced no response");
    if (budgetDay) {
      try {
        this.store!.settleModelTokens(
          budgetDay,
          reservedTokens,
          response.usage.totalTokens > 0 ? response.usage.totalTokens : reservedTokens,
        );
      } catch (error) {
        throw new Error(`settle daily model token budget: ${String(error)}`, { cause: error });
      }
    }
    if (costDay) {
      try {
        const actualCostUsd =
          (response.usage.inputTokens / 1e6) * this.config.agent.costPerMillionInputUsd +
          (response.usage.outputTokens / 1e6) * this.config.agent.costPerMillionOutputUsd;
        this.store!.settleModelCost(costDay, estimatedCostUsd, actualCostUsd);
      } catch (error) {
        console.warn("daily model cost settlement failed", { error: errorMessage(error) });
      }
    }
    if (this.hooks) await callAsyncHook(this.hooks.agentAfterModel, request, response);
    return response;
  }

  /**
   * 创建并驱动一次 Pi 会话：装配工具与扩展、订阅流式事件、记录轨迹与用量、
   * 维护会话条目与自适应压缩阈值，最后返回助手正文与 token 统计。
   * 不改变外部状态，所有副作用通过注入的回调与存储完成。
   */
  private async runSession(
    request: ModelRequest,
    workingDirectory: string,
    parentSignal?: AbortSignal,
    trace?: TraceContext,
    config: CorvexConfig = this.config,
    onToolExecuted?: () => void,
    retryInterjections = false,
    onActivity?: () => void,
  ): Promise<ModelResponse> {
    // 轮次级语言优先于全局配置：UI 按用户语言发送，所有可见提示必须一致使用。
    const noticeLanguage = request.responseLanguage ?? config.agent.responseLanguage;
    // 墙钟硬顶的倒计时基准；与 generate 的 wallTimer 同源，供 UI 显示剩余时间。
    const wallLimitMs = config.agent.sessionMaxWallTime ?? 0;
    const wallStartedAt = Date.now();
    // 无响应看门狗独立于上级信号：超时后中止当前会话，让轮次尽快以明确错误收尾，
    // 而不是在「运行中」状态下空等 SDK 多次重试。
    const stallController = new AbortController();
    // 单次模型请求的空闲超时也经此信号上抛，让上层拿到 TimeoutError 并归入 timed_out 终态。
    const requestAbortController = new AbortController();
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, stallController.signal, requestAbortController.signal])
      : AbortSignal.any([stallController.signal, requestAbortController.signal]);
    const agentDir = resolve(join(config.storage.root, "pi-agent"));
    // 对话轮次恢复同一会话的完整消息（含 tool_use/tool_result），而不是每轮新会话 + 文本历史。
    const sessionKey = request.taskType === "conversation" && request.conversationId && !request.noTools && !request.subagent
      ? request.conversationId
      : undefined;
    const subagentSessionId = request.subagent?.runId ? request.subagentSessionId : undefined;
    const savedHeadSha = sessionKey ? this.store?.conversationSessionHead(sessionKey) : undefined;
    const staleSession = Boolean(sessionKey && savedHeadSha && request.headSha && savedHeadSha !== request.headSha);
    const restoredEntries = sessionKey
      ? restoreSessionEntries(this.store?.conversationSessionEntries(sessionKey), staleSession)
      : subagentSessionId
        ? restoreSessionEntries(request.subagentSessionEntries ?? this.store?.getSubagentSessionEntries(subagentSessionId), false)
        : undefined;
    if (staleSession) {
      try {
        request.onContextDelta?.({
          id: `context-stale-${request.turnId ?? Date.now()}`,
          text: noticeLanguage === "zh-CN"
            ? "会话基线已前进：较早的工具结果来自旧提交并已丢弃；请用读取工具重新核实当前文件状态。"
            : "The session baseline advanced: earlier tool results came from an older commit and were dropped; re-read the current files before relying on them.",
        });
      } catch (error) {
        console.warn("stale session notice failed", { error: errorMessage(error) });
      }
    }
    const repositoryRoot = await realpath(workingDirectory);
    // linked worktree 的 `.git` 文件里写的是镜像裸库的 realpath（macOS 上 /var 会被解析到 /private/var），
    // 沙箱必须按同一 realpath 只读挂载，否则容器里的 git 解析不到 gitdir。
    const mirrorPath = request.conversationProjectId
      ? await realpath(join(resolve(config.storage.root), "mirrors", `${request.conversationProjectId}.git`)).catch(() => undefined)
      : undefined;
    // 专用的持久缓存目录：挂在容器 /corvex-cache，既不占用 tmpfs，也不污染 worktree。
    const cacheDir = request.conversationProjectId
      ? join(resolve(config.storage.root), "exec-cache", String(request.conversationProjectId))
      : undefined;
    if (cacheDir) await mkdir(cacheDir, { recursive: true, mode: 0o750 });
    // 会话级 /tmp：同一会话的多条命令共享，避免「上一条写到 /tmp、下一条读不到」。
    // 会话 ID 来自存储层，仍按格式收窄，防止异常值拼进宿主路径。
    const tmpDir = request.conversationId && /^[0-9a-f-]{36}$/i.test(request.conversationId)
      ? join(resolve(config.storage.root), "exec-tmp", request.conversationId)
      : undefined;
    if (tmpDir) await mkdir(tmpDir, { recursive: true, mode: 0o750 });
    const managedRoots = request.managedSkillRoots ?? [];
    const skillPathsResolved = [
      // 子代理的上下文与父轮隔离；设计约定技能不自动下放，只有定义里显式列出的才可用。
      ...(request.subagent ? [] : config.agent.skillPaths.map((path) => resolve(path))),
      ...managedRoots.map((root) => resolve(root.path)),
    ];
    const skillRoots = await Promise.all(skillPathsResolved.map((path) => realpath(path)));
    const skillLabels = assignSkillLabels(skillPathsResolved);
    // 模型可见的技能目录：只有 description 常驻上下文，正文用 skill:// URI 按需读取。
    const managedSkillSection = request.managedSkills?.length
      ? buildSkillCatalogSection(
          request.managedSkills
            .filter((skill) => !skill.disableModelInvocation && skill.description)
            .map((skill) => ({
              name: skill.commandName,
              description: `[${skill.scope === "global" ? "global" : "personal"}] ${skill.description}`,
              location: `skill://${skill.alias}/${skill.name}/${skill.skillFile}`,
              baseDir: `skill://${skill.alias}/${skill.name}`,
              ...(skill.allowedTools ? { allowedTools: skill.allowedTools } : {}),
            })),
          noticeLanguage,
        )
      : "";
    // 上传附件是会话级只读根（含早期轮次）；realpath 失败（已被用户删除）时跳过，不让整轮失败。
    const uploadEntries = (await Promise.all((request.uploads ?? []).map(async (upload) => {
      const root = await realpath(resolve(upload.rootPath)).catch(() => undefined);
      return root ? { id: upload.id, path: root } : undefined;
    }))).filter((entry): entry is { id: string; path: string } => entry !== undefined);
    // 虚拟路径协议的根表：模型只看到 worktree:// / skill://<alias> / upload://<id>。
    const readRoots: ReadRoot[] = [
      { scheme: "worktree", label: "", path: repositoryRoot },
      ...skillRoots.map((path, index) => ({ scheme: "skill" as const, label: skillLabels[index]!, path })),
      ...uploadEntries.map((upload) => ({ scheme: "upload" as const, label: upload.id, path: upload.path })),
    ];
    const providerId = "corvex-openai-compatible";
    const ownerUserId = request.conversationId
      ? this.store?.getConversation(request.conversationId)?.ownerUserId
      : undefined;
    const activeModel = ownerUserId
      ? this.store?.getActiveModelForUser(ownerUserId)
      : this.store?.getActiveModel();
    const providerApiKey = activeModel?.provider.apiKey ?? "";
    if (!providerApiKey) {
      // 给出可操作的错误，而不是让 SDK 抛 "No API key for provider"。
      const detail = activeModel
        ? `provider "${activeModel.provider.name}" has no API key`
        : "no active model is configured";
      throw new Error(
        `No model API key is available (${detail}). ` +
        "Add a provider with an API key and activate its model under Settings → Model.",
      );
    }
    const credentials = new InMemoryCredentialStore();
    await credentials.modify(providerId, async () => ({ type: "api_key", key: providerApiKey }));
    // 连接参数只来自当前生效模型（可能是用户个人供应商）；没有生效模型时上面已抛错。
    const providerBaseUrl = activeModel!.provider.baseUrl.replace(/\/+$/, "");
    const modelName = request.modelOverride || activeModel!.model.name;
    const runtime = await ModelRuntime.create({
      refreshOnCreate: false,
      modelsPath: null,
      credentials,
    });
    // 内部 Provider ID 只用于注册 SDK Provider；展示给用户的名称来自控制台的供应商设置。
    const providerLabel = config.agent.providerName || providerId;
    const completionsApi = openAICompletionsApi();
    const requestTimeout = config.agent.requestTimeout;
    // Node 内置 fetch 的 headersTimeout 固定 300 秒，会让 agent_request_timeout 形同虚设。
    // 用同包 undici 的 fetch + Agent，让连接/响应头/响应体都遵循运行时配置的超时。
    // 响应头/响应体超时略大于 Corvex 的空闲超时，确保由后者先触发并上抛 TimeoutError，
    // 而不是 undici 的 HeadersTimeoutError / BodyTimeoutError 把轮次归为普通 failed。
    const dispatcher = new UndiciAgent({
      connect: { timeout: Math.min(requestTimeout, 30_000) },
      headersTimeout: requestTimeout + 5_000,
      bodyTimeout: requestTimeout + 5_000,
    });
    const timedFetch: typeof globalThis.fetch = (input, init) =>
      undiciFetch(input as string | URL, { ...init, dispatcher } as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;
    // 任意模型活动（响应头、正文、思考、工具调用）都会重置看门狗计时。
    let lastActivityAt = performance.now();
    // 单次模型请求的空闲计时器：慢模型的流式输出只要持续有活动就续期，
    // 不把「生成耗时较长」误判成超时；总时长的硬顶由 sessionMaxWallTime 控制。
    let activeRequestTimer: TimeoutHandle | undefined;
    const markActivity = () => {
      lastActivityAt = performance.now();
      activeRequestTimer?.refresh();
      onActivity?.();
    };
    // 单次模型请求结束（正常完成、失败或转工具执行）后立即释放空闲计时器，
    // 避免请求间隙或长工具执行期间旧计时器误中止整轮。
    const finishRequestTimer = () => {
      activeRequestTimer?.dispose();
      activeRequestTimer = undefined;
    };
    // 工具执行期间模型本就在等待：工具自带 timeout，不能被"模型无输出"看门狗抢先中止。
    let runningToolCount = 0;
    let activeModelCall: {
      traceId: number;
      startedAt: number;
      round: number;
      requestStartedAt?: string;
      requestStartedAtMono?: number;
      responseHeadersMs?: number;
      firstTokenAt?: number;
      firstTokenMs?: number;
    } | undefined;
    let pendingRequestTiming: {
      requestStartedAt: string;
      requestStartedAtMono: number;
      responseHeadersMs?: number;
    } | undefined;
    const requestOptions = (options: StreamOptions | undefined) => {
      finishRequestTimer();
      const requestTimer = timeoutAfter(requestTimeout, "model request");
      activeRequestTimer = requestTimer;
      requestTimer.signal.addEventListener("abort", () => {
        if (!requestAbortController.signal.aborted) {
          requestAbortController.abort(requestTimer.signal.reason);
        }
      }, { once: true });
      const requestStartedAtMono = performance.now();
      const requestStartedAt = new Date().toISOString();
      const requestTiming: {
        requestStartedAt: string;
        requestStartedAtMono: number;
        responseHeadersMs: number | undefined;
      } = { requestStartedAt, requestStartedAtMono, responseHeadersMs: undefined };
      pendingRequestTiming = requestTiming;
      return {
        ...options,
        signal: options?.signal
          ? AbortSignal.any([options.signal, requestTimer.signal])
          : requestTimer.signal,
        fetch: timedFetch,
        onResponse: async (response: Parameters<NonNullable<StreamOptions["onResponse"]>>[0], responseModel: Parameters<NonNullable<StreamOptions["onResponse"]>>[1]) => {
          markActivity();
          const responseHeadersMs = performance.now() - requestStartedAtMono;
          requestTiming.responseHeadersMs ??= responseHeadersMs;
          if (activeModelCall?.requestStartedAtMono === requestStartedAtMono) {
            activeModelCall.responseHeadersMs ??= responseHeadersMs;
          }
          await options?.onResponse?.(response, responseModel);
        },
      };
    };
    runtime.registerNativeProvider(createProvider({
      id: providerId,
      name: "Corvex OpenAI-compatible provider",
      baseUrl: providerBaseUrl,
      auth: {
        apiKey: {
          name: "Corvex OpenAI-compatible API key",
          resolve: async ({ credential }) => ({
            auth: credential?.key ? { apiKey: credential.key } : {},
          }),
        },
      },
      models: [
        {
          id: modelName,
          name: modelName,
          api: "openai-completions",
          provider: providerId,
          baseUrl: providerBaseUrl,
          input: config.agent.visionEnabled ? ["text", "image"] : ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          // 推理默认开启：关闭会让模型在工具调用之间跳过思考，容易凭对话文本臆测而不是核实。
          // 不支持推理的服务商可在运维台关闭；用户可在输入框旁单独调整思考等级。
          reasoning: config.agent.reasoningEnabled && config.agent.thinkingLevel !== "off",
          contextWindow: config.agent.contextWindow,
          maxTokens: config.agent.maxOutputTokens,
        },
      ],
      api: {
        "openai-completions": {
          stream: (model, context, options) =>
            completionsApi.stream(model, context, requestOptions(options)),
          streamSimple: (model, context, options) =>
            completionsApi.streamSimple(model, context, requestOptions(options)),
        },
      },
    }));
    const model = runtime.getModel(providerId, modelName);
    if (!model) throw new Error("Pi could not resolve the configured model");
    const toolAccess = getAgentToolAccess(request.taskType, config.agent);
    const gitlab = request.gitlab ?? this.gitlab;
    const workspace = trace?.workspace;
    // 执行环境：自由命令在受控后端执行；仅对话轮次且有 worktree 时注册。
    const execution = config.execution;
    const executionBackend: ExecutionBackend | undefined
      = execution?.enabled && request.taskType === "conversation" && workspace && request.conversationId && request.turnId
        ? execution.backend === "local"
          ? new LocalExecutionBackend()
          : new SandboxExecutionBackend(execution.sandbox)
        : undefined;
    const executionLimits = execution?.backend === "sandbox" ? execution.sandbox : execution?.local;
    // 压缩阈值由工具结果预算推导：SDK 只能估算「最后一条回复之后新增的」工具结果，
    // 预留必须覆盖这段最坏增量加上输出预留，否则估算偏低的请求仍会超窗。
    const compactionReserveTokens = resolveCompactionReserveTokens(
      config.agent.contextWindow,
      config.agent.maxOutputTokens,
      config.agent.compactionReserveTokens,
    );
    const compactionKeepRecentTokens = resolveCompactionKeepRecentTokens(
      config.agent.contextWindow,
      config.agent.compactionKeepRecentTokens,
      compactionReserveTokens,
    );
    // SDK 自身的阈值放到接近窗口，只保留溢出压缩；主动折叠统一由 ACP 引擎负责。
    const sdkReserveTokens = Math.min(compactionReserveTokens, 1_024);
    const compactionHardCap = config.agent.contextWindow - config.agent.maxOutputTokens - 1_024;
    const selfCompactThreshold = Math.max(1_024, compactionHardCap);

    /** 把上下文治理提示推给 UI；回调异常只记日志，不能影响模型循环。 */
    const emitContextStream = (context: ConversationStreamContext) => {
      if (!request.onContextDelta) return;
      try {
        request.onContextDelta(context);
      } catch (error) {
        console.warn("context stream callback failed", { error: errorMessage(error) });
      }
    };
    // 任务级软预算：达到轮次/输出上限时用 steer 要求收尾，不中止本轮。
    const taskBudget = createTaskBudgetState();
    const taskBudgetLimits = {
      maxRounds: config.agent.taskMaxRounds,
      maxOutputTokens: config.agent.taskMaxOutputTokens,
      hardMaxRounds: config.agent.taskMaxRoundsHard ?? 0,
      hardMaxOutputTokens: config.agent.taskMaxOutputTokensHard ?? 0,
      hardMaxToolCalls: config.agent.maxToolCallsHard ?? 0,
    };
    let hardStopError: BudgetExhaustedError | undefined;
    // 压缩的事件 id、触发信息与失败次数都由 context 扩展持有；宿主只保留「最近一次
    // 压缩的起点」，供 session 级的 compaction_start/end 对齐提示、轨迹与指标。
    let contextEventSeq = 0;
    let pendingCompact: {
      id: string;
      trigger: { reason?: string; tokens: number; window: number; threshold: number };
      before?: ContextSnapshot;
    } | undefined;
    const tokenCounter = createProviderTokenCounter(providerBaseUrl);
    let acpLastSummary: string | undefined;
    let appendAcpCompaction: ((summary: string, tokens: number) => void) | undefined;
    // 主动折叠统一由 ACP 内核负责；SDK 近窗口压缩仍是安全网。
    // 子代理与父轮次共享 conversationId，避免两个引擎并发覆盖同一份状态。
    const acpEngine = request.conversationId && !request.subagent
      ? new AcpContextEngine({
        conversationId: request.conversationId,
        model: modelName,
        contextWindow: config.agent.contextWindow,
        persist: this.store ? {
          load: (id, model, window) => this.store!.getAcpState(id, model, window),
          save: (id, state, contentStore, model, window, report) =>
            this.store!.saveAcpState(id, state, contentStore, model, window, report),
        } : undefined,
        onNotice: (text) => emitContextStream({
          id: `acp-${request.conversationId}`,
          text: redactModelFacingText(text).slice(0, 2_000),
        }),
      })
      : undefined;
    // 命令输出流桥接：定义在扩展工厂之前，便于 run_command 工具在注册时捕获。
    const emitExecStream = (delta: ExecDelta) => {
      if (!request.onExecDelta) return;
      try {
        request.onExecDelta(delta);
      } catch (error) {
        console.warn("exec stream callback failed", { error: errorMessage(error) });
      }
    };
    // 执行选项在扩展注册前构造，供 run_command 与技能命令共用同一后端/审计/流式链路。
    const execOptions = executionBackend
      ? {
          backend: executionBackend,
          cwd: repositoryRoot,
          ...(request.conversationId ? { conversationId: request.conversationId } : {}),
          mirrorPath,
          cachePath: cacheDir,
          tmpPath: tmpDir,
          tmpMaxBytes: config.execution.sandbox.tmpfsSizeMb * 1024 * 1024,
          signal,
          maxTimeoutMs: executionLimits.timeoutMs,
          maxOutputBytes: executionLimits.maxOutputBytes,
          ...(execution.backend === "local"
            ? { detached: new DetachedJobStore(join(resolve(config.storage.root), "exec-jobs")) }
            : {}),
          onExecStart: (execId: string, stop: (reason: string) => void) => request.onExecStart?.(execId, stop),
          onExecEnd: (execId: string) => request.onExecEnd?.(execId),
          onExecDelta: emitExecStream,
          onExecuted: (result: ExecutionResult) => {
            // 审计：记录操作者/会话/轮次/命令前缀/后端/退出码，不记完整敏感命令。
            if (this.store && request.actorId !== undefined) {
              this.store.insertExecutionAudit(
                request.actorId,
                request.conversationId ?? "",
                request.turnId ?? "",
                previewCommand(result.command),
                result.backend,
                result.exitCode,
              );
            }
          },
        }
      : undefined;
    /**
     * 硬熔断的统一出口：预算扩展与工具循环扩展各自判定，都经这里落终态并中止会话。
     * 只处理第一次，避免多个扩展同时触发时重复 abort。
     */
    const handleExhausted = (reason: BudgetExhaustedReason, value: number) => {
      if (hardStopError) return;
      const error = new BudgetExhaustedError(reason, value, noticeLanguage);
      hardStopError = error;
      emitContextStream({ id: `task-budget-hard-${reason}`, text: error.message });
      void session.abort();
      // 同时 abort 传给执行后端的 signal，使已在运行的命令子进程被 kill，
      // 避免预算耗尽后长命令继续占用沙箱/宿主资源。
      requestAbortController.abort(error);
    };
    const resourceLoader = new DefaultResourceLoader({
      cwd: agentDir,
      agentDir,
      noContextFiles: true,
      noThemes: true,
      noPromptTemplates: true,
      additionalSkillPaths: skillPathsResolved,
      extensionFactories: [
        // 项目指导：每轮从固定 SHA 的 worktree 现读，框定后注入 system prompt。
        createProjectGuidanceExtension({
          worktreeRoot: repositoryRoot,
          enabled: config.agent.projectAgentsMd,
          maxBytes: config.agent.projectAgentsMdMaxBytes,
          language: noticeLanguage,
          onNotice: (bytes, truncated) => {
            emitContextStream({
              id: `project-guidance-${request.conversationId ?? "turn"}`,
              text: projectGuidanceNoticeText(noticeLanguage, bytes, truncated),
            });
          },
        }),
        // UI 流桥接：正文/思考/工具/计划卡片，独立于 trace 与循环检测。
        createStreamBridgeExtension({
          onText: request.onTextDelta,
          onThinking: request.onThinkingDelta,
          onTool: request.onToolDelta,
          onScheduleCard: request.onScheduleCard,
        }),
        // 工具循环检测：自包含状态，重复调用或连续失败时提示换策略，硬阈值走统一熔断。
        createToolLoopExtension({
          language: noticeLanguage,
          onNotice: emitContextStream,
          onExhausted: handleExhausted,
        }),
        // 任务预算观察：软提示走 UI 与 steer，硬熔断由外层落终态并 abort。
        createTaskObserveExtension({
          taskBudget,
          limits: taskBudgetLimits,
          language: noticeLanguage,
          startedAt: Date.now(),
          turnId: request.turnId,
          onNotice: emitContextStream,
          onSteer: (text) => {
            void session.steer(text).catch((error: unknown) => {
              console.warn("task budget steer failed", { error: errorMessage(error) });
            });
          },
          onProgress: (progress) => {
            try {
              request.onProgressDelta?.(progress);
            } catch (error) {
              console.warn("progress stream callback failed", { error: errorMessage(error) });
            }
          },
          onExhausted: handleExhausted,
          toolResultByteLimit: resolveTurnToolResultBytes(
            config.agent.contextWindow,
            config.agent.turnToolResultBytes,
          ),
          toolBudgetWarningRatio: 0.75,
        }),
        // 把本轮真实注册的全部工具写进系统提示词：SDK 在自定义 systemPrompt 下不会
        // 自动生成 tools 段，模型只能看到函数 schema，无法在能力类提问中感知全部工具。
        createToolCatalogExtension(noticeLanguage, request.toolCatalogHooks),
        // 当前日期以服务端时钟为准；noTools 会话会被 SDK 整体禁用，无需特殊分支。
        createDateTimeExtension(),
        // 技能能力统一扩展：目录、个人安装与固定命令按需注册，共用同一授权边界。
        createSkillExtension({
          ...(managedSkillSection ? { catalogSection: managedSkillSection } : {}),
          ...(request.skillInstall ? { install: request.skillInstall } : {}),
          ...(execOptions && request.skillCommandCatalog && request.skillCommandCatalog.available().length > 0
            ? { command: { options: execOptions, catalog: request.skillCommandCatalog } }
            : {}),
        }),
        // 最终回答的建议块由扩展解析后回传，Runner 不再自己扫描正文。
        createFollowupsExtension({
          enabled: config.agent.followupsEnabled,
          count: config.agent.followupsCount,
          onParsed: (result, source) => {
            try {
              request.onFollowupsParsed?.(result, source);
            } catch (error) {
              console.warn("followups callback failed", { error: errorMessage(error) });
            }
          },
        }),
        // 高风险声明校验：扩展自己累积工具证据，只对最终回答回传未验证项。
        createClaimVerificationExtension({
          language: noticeLanguage,
          onResult: (result) => {
            try {
              request.onClaimVerification?.(result);
            } catch (error) {
              console.warn("claim verification callback failed", { error: errorMessage(error) });
            }
          },
        }),
        // 验收器回复由扩展解析，外层只消费 PASS/FAIL 结果。
        ...(request.onGoalValidation
          ? [createGoalValidationExtension({
              language: noticeLanguage,
              onResult: (result) => {
                try {
                  request.onGoalValidation?.(result);
                } catch (error) {
                  console.warn("goal validation callback failed", { error: errorMessage(error) });
                }
              },
            })]
          : []),
        // 自动续跑轮次：把目标与上次进度注入 system prompt，避免模型从头重来。
        ...(request.continuationPrompt
          ? [createContinuationExtension({ prompt: request.continuationPrompt })]
          : []),
        // 轮内增量 checkpoint：每若干次工具调用落一次会话条目，硬崩溃时少丢进度。
        createIncrementalCheckpointExtension({ onCheckpoint: () => persistSessionEntries() }),
        ...(request.backgroundResults && request.backgroundResults.length > 0
          ? [createBackgroundNotifyExtension({
              results: request.backgroundResults,
              language: noticeLanguage,
            })]
          : []),
        // 任务交接文档：每轮结束刷新磁盘投影，供新 worker 或人工接手。
        ...(request.taskState
          ? [createTaskStateExtension({
              language: noticeLanguage,
              snapshot: request.taskState.snapshot,
              write: request.taskState.write,
            })]
          : []),
        // 首轮标题：开始时用用户输入生成，结束后再用用户输入 + 回答精炼。
        ...(request.titleContext && request.onTitle && request.isFirstTurn
          ? [createConversationTitleExtension({
              isFirstTurn: request.isFirstTurn,
              userRequest: request.titleContext.userRequest,
              deterministicTitle: request.titleContext.deterministicTitle,
              currentTitle: request.titleContext.currentTitle,
              language: noticeLanguage,
              workspacePath: workingDirectory,
              signal: signal ?? new AbortController().signal,
              ...(trace ? { trace: trace.scope } : {}),
              generate: (req, path, sig, tr) => this.generate(req, path, sig, tr),
              onTitle: request.onTitle,
            })]
          : []),
        // 先于其它工具注册：在结果进入会话历史之前按窗口预算截断，避免单轮工具输出
        // 在 SDK 下一次压缩检查之前把窗口顶爆。
        createToolResultBudgetExtension(config.agent.contextWindow),
        createFsReadExtension(
          readRoots,
          workspace && this.git
            ? (query, path) => this.git!.grep(workspace, query, path, signal)
            : undefined,
          workspace && this.git
            ? (path) => this.git!.getWorkspaceDiff(workspace, path, signal)
            : undefined,
        ),
        // 图片按需查看：只读根已覆盖全会话附件，视觉模型才注册该工具。
        ...(config.agent.visionEnabled
          ? [createImageViewExtension({ roots: readRoots, maxBytes: imageUploadMaxBytes, signal })]
          : []),
        ...(toolAccess.webFetch
          ? [
              createWebReadExtension(config.agent.webBlockedHosts, signal),
              // 下载仅在对话 worktree 可用时注册；与 web_fetch 共用 SSRF 防护与 DNS 固定。
              createWebDownloadExtension(workingDirectory, config.agent.webBlockedHosts, signal),
            ]
          : []),
        ...(toolAccess.webSearch
          ? [createWebSearchExtension(
              config.agent.webSearchMaxQueries,
              config.agent.webBlockedHosts,
              signal,
              {
                backends: config.agent.webSearchBackends,
                searxngBaseUrl: config.agent.searxngBaseUrl,
                tavilyApiKey: config.agent.tavilyApiKey,
                apiKeys: {
                  tavily: config.agent.tavilyApiKey,
                  exa: config.agent.exaApiKey,
                  you: config.agent.youApiKey,
                  tinyfish: config.agent.tinyfishApiKey,
                },
                health: request.searchHealth,
              },
            )]
          : []),
        ...(execOptions ? [createExecutionExtension(execOptions)] : []),
        ...(request.taskType === "conversation"
          ? [createScheduledTaskExtension({
              ...(request.conversationId && this.store
                ? {
                    conversationId: request.conversationId,
                    store: {
                      create: (input) => this.store!.createScheduledTask(input),
                      list: (ownerUserId) => this.store!.listScheduledTasks(ownerUserId),
                      get: (id) => this.store!.getScheduledTask(id),
                      cancel: (id, ownerUserId) => this.store!.deleteScheduledTask(id, ownerUserId),
                      conversationOwner: (conversationId) => this.store!.getConversation(conversationId)?.ownerUserId,
                    },
                  }
                : {}),
            })]
          : []),
        ...(request.taskType === "conversation"
          ? [createPlanExtension({
              ...(request.conversationId && this.store
                ? {
                    conversationId: request.conversationId,
                    store: {
                      get: (id) => this.store!.getConversationPlan(id),
                      save: (id, steps) => this.store!.saveConversationPlan(id, steps),
                    },
                  }
                : {}),
            })]
          : []),
        ...(request.taskType === "conversation"
          ? [createGoalExtension({
              ...(request.conversationId && this.store
                ? {
                    conversationId: request.conversationId,
                    store: {
                      get: (id) => this.store!.getConversationGoal(id),
                      save: (id, criteria) => this.store!.saveConversationGoal(id, criteria),
                    },
                  }
                : {}),
            })]
          : []),
        ...(request.subagentHooks && (request.subagentDepth ?? 0) < config.agent.subagentMaxDepth
          ? [createSubagentExtension({
              hooks: request.subagentHooks,
              depth: request.subagentDepth ?? 0,
              maxDepth: config.agent.subagentMaxDepth,
              outputChars: config.agent.subagentOutputChars,
              workspacePath: workingDirectory,
            })]
          : []),
        ...(request.taskType === "conversation" && request.turnTools
          ? [createTurnToolsExtension(request.turnTools)]
          : []),
        ...(request.taskType === "conversation" && request.fs
          ? [createFsWriteExtension(request.fs)]
          : []),
        ...(request.taskType === "conversation" && request.gitTools
          ? [createGitExtension(request.gitTools, {
            allowGitWrites: request.allowGitWrites === true,
            deniedMessage: request.deniedGitWriteMessage,
          })]
          : []),
        ...(request.conversationMode === "gitlab" && gitlab && request.conversationProjectId
          ? [createGitLabExtension({
              getProject: () => gitlab!.getProject(request.conversationProjectId!, signal),
              listIssues: (options) => gitlab!.listIssues(request.conversationProjectId!, options, signal),
              listMergeRequests: (options) => gitlab!.listMergeRequests(request.conversationProjectId!, options, signal),
              getIssue: (issueIid) => gitlab!.getIssue(request.conversationProjectId!, issueIid, signal),
              getMergeRequest: (mrIid) => gitlab!.getMergeRequest(request.conversationProjectId!, mrIid, signal),
              getMergeRequestChanges: (mrIid) => gitlab!.getMergeRequestChanges(request.conversationProjectId!, mrIid, signal),
              getIssueComments: (issueIid, limit) => gitlab!.getIssueComments(request.conversationProjectId!, issueIid, limit, signal),
              getMergeRequestComments: (mrIid, limit) => gitlab!.getMergeRequestComments(request.conversationProjectId!, mrIid, limit, signal),
              getMergeRequestCommits: (mrIid, page, perPage) => gitlab!.getMergeRequestCommits(request.conversationProjectId!, mrIid, page, perPage, signal),
              createIssue: (input) => gitlab!.createIssue(request.conversationProjectId!, input, signal),
              updateIssue: (issueIid, update) => gitlab!.updateIssue(request.conversationProjectId!, issueIid, update, signal),
              deleteIssue: (issueIid) => gitlab!.deleteIssue(request.conversationProjectId!, issueIid, signal),
              postIssueNote: (issueIid, noteBody) => gitlab!.postIssueNote(request.conversationProjectId!, issueIid, noteBody, signal),
              updateIssueNote: (issueIid, noteId, noteBody) => gitlab!.updateIssueNote(request.conversationProjectId!, issueIid, noteId, noteBody, signal),
              deleteIssueNote: (issueIid, noteId) => gitlab!.deleteIssueNote(request.conversationProjectId!, issueIid, noteId, signal),
              createMergeRequest: (input) => gitlab!.createMergeRequest(request.conversationProjectId!, input, signal),
              updateMergeRequest: (mrIid, update) => gitlab!.updateMergeRequest(request.conversationProjectId!, mrIid, update, signal),
              deleteMergeRequest: (mrIid) => gitlab!.deleteMergeRequest(request.conversationProjectId!, mrIid, signal),
              mergeMergeRequest: (mrIid, options) => gitlab!.mergeMergeRequest(request.conversationProjectId!, mrIid, options, signal),
              approveMergeRequest: (mrIid) => gitlab!.approveMergeRequest(request.conversationProjectId!, mrIid, signal),
              unapproveMergeRequest: (mrIid) => gitlab!.unapproveMergeRequest(request.conversationProjectId!, mrIid, signal),
              postMergeRequestNote: (mrIid, noteBody) => gitlab!.postNote(request.conversationProjectId!, mrIid, noteBody, signal),
              updateMergeRequestNote: (mrIid, noteId, noteBody) => gitlab!.updateMergeRequestNote(request.conversationProjectId!, mrIid, noteId, noteBody, signal),
              deleteMergeRequestNote: (mrIid, noteId) => gitlab!.deleteMergeRequestNote(request.conversationProjectId!, mrIid, noteId, signal),
              listMergeRequestDiscussions: (mrIid) => gitlab!.listMergeRequestDiscussions(request.conversationProjectId!, mrIid, signal),
              resolveDiscussion: (mrIid, discussionId, resolve) => gitlab!.resolveDiscussion(request.conversationProjectId!, mrIid, discussionId, resolve, signal),
            })]
          : []),
        createContextExtension({
          ids: { conversationId: request.conversationId ?? "", turnId: request.turnId ?? "" },
          contextWindow: config.agent.contextWindow,
          reservedOutput: config.agent.maxOutputTokens,
          threshold: selfCompactThreshold,
          signal,
          tokenCounter,
          // 宿主给兜底提示取号时用同一序列，保证一次压缩只有一个事件 id。
          nextId: () => `context-${++contextEventSeq}`,
          // 关闭时完全不注册快照钩子，避免每次请求多做一次 token 计数调用；
          // 子代理复用父轮的 conversationId/turnId 做审计关联，但其快照不能混进父会话
          // 的「上下文」页：否则会挤占 300 条上限并让父轮看到另一个会话的上下文。
          inspect: this.hooks && config.agent.contextInspectEnabled && request.conversationId &&
            request.turnId && !request.subagent
            ? { maxItems: config.agent.contextInspectMaxItems, maxPreviewChars: config.agent.contextInspectMaxPreviewChars }
            : undefined,
          summarize: async (event, snapshot, eventSignal) => {
            const { text, usage } = await generateSummaryWithUsage(
              event.preparation.messagesToSummarize as never,
              model,
              undefined,
              providerApiKey,
              undefined,
              eventSignal,
              domainSummaryInstructions(noticeLanguage),
              event.preparation.previousSummary,
              undefined,
              (summaryModel, context, options) => runtime.streamSimple(summaryModel, context, options),
            );
            return {
              summary: text,
              firstKeptEntryId: event.preparation.firstKeptEntryId,
              tokensBefore: snapshot.tokens ?? event.preparation.tokensBefore,
              estimatedTokensAfter: Math.ceil(text.length / 4),
              usage,
            };
          },
          // 上下文相关的一切只走这一个出口：快照落库、压缩提示与摘要失败。
          emit: (contextEvent) => {
            if (contextEvent.type === "snapshot") {
              if (!this.hooks) return;
              void callAsyncHook(this.hooks.contextSnapshot, contextEvent.snapshot).catch((error: unknown) => {
                console.warn("context snapshot hook failed", { error: errorMessage(error) });
              });
              return;
            }
            if (contextEvent.type === "compact-start") {
              pendingCompact = {
                id: contextEvent.id,
                trigger: contextEvent.trigger,
                before: contextEvent.snapshot,
              };
              emitContextStream({
                id: contextEvent.id,
                text: contextNoticeText(noticeLanguage, "start", contextEvent.trigger.tokens, undefined, contextEvent.trigger),
              });
              return;
            }
            if (contextEvent.type === "compact-failed") {
              emitContextStream({ id: contextEvent.id, text: contextNoticeText(noticeLanguage, "failed") });
              return;
            }
            console.warn("context compaction summarize failed", { error: contextEvent.error.message });
          },
        }),
        ...(acpEngine ? [createAcpExtension(acpEngine, (summary, tokens) => {
          acpLastSummary = redactSensitiveText(summary);
          appendAcpCompaction?.(summary, tokens);
        })] : []),
        // 上下文洞察通过 hook 接入：PiAgent 只产出有界快照，落库由默认 tap 完成。
        // 关闭时完全不注册扩展，避免每次请求多做一次 token 计数调用。
        // 子代理复用父轮的 conversationId/turnId 做审计关联，但其快照不能混进父会话
        // 的「上下文」页：否则会挤占 300 条上限并让父轮看到另一个会话的上下文。
      ].map((factory) => filterSubagentTools(
        factory,
        request.subagent ? new Set(request.subagent.allowedTools) : undefined,
      )),
      systemPrompt: request.systemPrompt,
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: agentDir,
      agentDir,
      modelRuntime: runtime,
      model,
      resourceLoader,
      // 压缩阈值与配置的上下文窗口绑定：SDK 默认值按 200K 窗口调过，直接沿用
      // 会让 128K 窗口在压缩前就已超限。这里用内存设置管理器覆盖，不落盘。
      settingsManager: SettingsManager.inMemory({
        compaction: {
          enabled: true,
          reserveTokens: sdkReserveTokens,
          keepRecentTokens: compactionKeepRecentTokens,
        },
        // 显式压低各级思考预算（SDK 默认 medium 就 8192，容易吃光整个输出预算）。
        thinkingBudgets: resolveThinkingBudgets(config.agent.maxOutputTokens),
        // 瞬时模型错误交给 SDK 在 agent run 内重试；Corvex 只提供策略参数与提示。
        retry: resolveSdkRetrySettings({
          maxAttempts: config.agent.llmRetryMaxAttempts,
          baseDelayMs: config.agent.llmRetryBaseDelayMs,
          maxDelayMs: config.agent.llmRetryMaxDelayMs,
        }),
      }),
      sessionManager: restoredEntries
        ? SessionManager.inMemory(agentDir, undefined, restoredEntries)
        : SessionManager.inMemory(),
      noTools: request.noTools ? "all" : "builtin",
      // 显式使用当前生效等级；全局关闭推理时统一为 off。
      thinkingLevel: config.agent.reasoningEnabled ? config.agent.thinkingLevel : "off",
    });
    if (acpEngine) {
      // ACP 折叠后写入 SDK 原生压缩检查点：下一轮恢复时会从摘要处继续，且不再重复生成摘要。
      appendAcpCompaction = (summary, tokens) => {
        try {
          session.sessionManager.appendCompaction(
            redactSensitiveText(summary), null, tokens, { engine: "acp-kernel" }, true,
          );
        } catch (error) {
          console.warn("ACP compaction checkpoint could not be appended", { error: errorMessage(error) });
        }
      };
    }
    /**
     * 宿主兜底折叠：内核的 nudge 只是建议，模型可能连续忽略；窗口越线时也不能再等。
     * 由宿主写一次摘要并套用折叠，每轮最多一次，折叠后下一轮注入的消息会明显变少。
     * 摘要是模型生成的，仍走 compress() 的脱敏与落盘路径，与模型自己折叠无差别。
     */
    const forceFoldIfNeeded = async (): Promise<void> => {
      if (!acpEngine) return;
      const plan = await acpEngine.forceFoldPlan();
      if (!plan) return;
      try {
        const { text } = await generateSummaryWithUsage(
          [{
            role: "user" as const,
            content: [{ type: "text" as const, text: plan.text }],
            timestamp: Date.now(),
          }] as Parameters<typeof generateSummaryWithUsage>[0],
          model,
          undefined,
          providerApiKey,
          undefined,
          signal,
          domainSummaryInstructions(noticeLanguage),
          undefined,
          undefined,
          (summaryModel, context, options) => runtime.streamSimple(summaryModel, context, options),
        );
        const summary = text.trim();
        if (!summary) return;
        const applied = await acpEngine.compress([
          { startRef: plan.startRef, endRef: plan.endRef, summary },
        ]);
        if (applied.blocksCreated <= 0) return;
        const folded = acpEngine.takeSummary();
        if (folded) {
          // 与模型自己折叠一致：复用为滚动摘要，并写入 SDK 压缩检查点。
          acpLastSummary = folded;
          appendAcpCompaction?.(folded, applied.tokensCompressed);
        }
        emitContextStream({
          id: `context-host-fold-${request.turnId ?? request.conversationId}`,
          text: contextNoticeText(noticeLanguage, "forced", plan.tokens, applied.tokensCompressed),
        });
        this.store?.recordContextMetric("compaction", 1);
      } catch (error) {
        // 兜底折叠失败不影响本轮结果：下一轮会按同样条件重试一次。
        console.warn("host-forced context fold failed", { error: errorMessage(error) });
      }
    };
    // 插话在会话就绪后才可投递：一次边界把积压的补充消息一起交给模型，避免
    // 逐条拆散到多次模型调用里，让用户误以为补充只被看见一半。
    if (request.steer) {
      session.setSteeringMode("all");
      request.steer.bind((text) => session.steer(text));
      request.steer.onStatus((status) => request.onSteerStatus?.(status));
      // 重试会创建新会话；已投递给旧会话的插话必须重新投给新会话，否则用户补充静默丢失。
      if (retryInterjections && restoredEntries) {
        for (const text of request.steer.delivered()) session.steer(text);
      }
    }
    // 历史以独立消息注入：模型看到的是真实轮次，而不是一条巨型 user 消息，
    // SDK 的压缩切点也才能在正确的轮次边界上工作。恢复完整会话时已含这些消息，跳过注入。
    if (!restoredEntries) {
      const history = request.history ?? [];
      let prepared = history;
      if (acpEngine && history.length > 0) {
        // ACP 每轮只处理一次历史：用真实 token 计数驱动内核管线，结果直接作为注入消息。
        const historyText = history.map((message) => message.content).join("\n");
        let counted: number | undefined;
        try {
          counted = await tokenCounter.count(historyText, signal);
        } catch (error) {
          console.warn("ACP token count failed; using estimate", { error: errorMessage(error) });
        }
        this.store?.recordContextMetric(counted === undefined ? "token_count_fallback" : "token_count_real", 1);
        const tokens = counted ?? estimateTokens(historyText);
        const hasState = this.store?.getAcpState(request.conversationId!, modelName, config.agent.contextWindow) !== undefined;
        // 派生会话没有压缩状态：先按复制来的历史重建块与 ref，再做本轮管线。
        if (!hasState) await acpEngine.rebuild(history, tokens);
        prepared = await acpEngine.transform(history, tokens) as typeof history;
      }
      for (const message of seedHistoryMessages(prepared, providerId, modelName)) {
        session.sessionManager.appendMessage(message);
      }
    } else if (acpEngine) {
      // 恢复会话已含历史，只让内核重新读取现有消息以建立状态；不再注入一遍。
      const entries = (session.sessionManager as unknown as {
        buildSessionProjection(): { messages: unknown[] };
      }).buildSessionProjection().messages;
      const text = messagesToText(entries);
      let counted: number | undefined;
      try {
        counted = await tokenCounter.count(text, signal);
      } catch (error) {
        console.warn("ACP token count failed; using estimate", { error: errorMessage(error) });
      }
      this.store?.recordContextMetric(counted === undefined ? "token_count_fallback" : "token_count_real", 1);
      const tokens = counted ?? estimateTokens(text);
      const hasState = this.store?.getAcpState(request.conversationId!, modelName, config.agent.contextWindow) !== undefined;
      if (!hasState) await acpEngine.rebuild(entries, tokens);
      await acpEngine.transform(entries, tokens);
    }
    const activeTools = new Map<string, { traceId: number; startedAt: number }>();
    let modelCallCount = 0;
    // 缓存命中按本轮所有模型响应累加；SDK 的 session 统计是跨轮累计值，不能直接当本轮用量。
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let currentRound = 0;
    const recordedContextEntryIds = new Set<string>();
    let hasRecordedContext = false;
    // 最终助手消息的错误原因：`session.prompt()` 在服务端报错（如上下文超限）时仍会正常
    // 返回，若不记录就会把上一条历史回复当成本轮成功结果，超限重试也就永远不会触发。
    let lastAssistantError: string | undefined;
    let lastCompactionSummary: string | undefined;
    // 流式正文、思考与工具调用只做展示，不参与判定；回调异常不能影响模型执行。
    // SDK 的 tool_execution_end 事件不带 args，缓存原始入参供 hook 与循环检测共用。
    // 必须存原始对象而不是 JSON 字符串，否则 toolSignature 的稳定序列化会被绕过。
    const streamToolInputs = new Map<string, unknown>();
    let endedToolArgs: unknown = null;
    // 正文/思考/工具流与计划卡片由 createStreamBridgeExtension 独立桥接，不在这里重复处理。
    let activeCompaction: {
      streamId: string;
      traceId?: number;
      reason: string;
      startedAt: number;
      before?: ContextSnapshot;
    } | undefined;
    const unsubscribe = session.subscribe((event) => {
      // 重试门禁必须在 trace 早退之前：模型一旦产出工具调用就可能已发生外部写入。
      if (event.type === "tool_execution_start" ||
          (event.type === "message_end" && event.message.role === "assistant" &&
           event.message.content.some((part) => part.type === "toolCall"))) {
        onToolExecuted?.();
      }
      // SDK 自动重试：只展示提示，不把它当成模型输出（看门狗不续期）。
      if (event.type === "auto_retry_start") {
        finishRequestTimer();
        try {
          request.onContextDelta?.({
            id: `context-llm-retry-${event.attempt}`,
            text: buildLlmRetryNotice(
              noticeLanguage, event.errorMessage, event.attempt, event.maxAttempts, event.delayMs,
            ),
          });
        } catch (noticeError) {
          console.warn("llm retry notice failed", { error: errorMessage(noticeError) });
        }
        console.warn("SDK auto retry scheduled", {
          taskType: request.taskType,
          attempt: event.attempt,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
        });
      }
      // 只在真正产出内容时重置看门狗：失败响应与 SDK 重试不算「模型有输出」。
      if (event.type === "tool_execution_start") {
        finishRequestTimer();
        runningToolCount += 1;
        // 本轮一旦执行过工具，SDK 的整轮重试会重放工具调用，可能重复外部写入；关闭自动重试。
        session.setAutoRetryEnabled(false);
      }
      if (event.type === "tool_execution_end") runningToolCount = Math.max(0, runningToolCount - 1);
      // 插话进入模型上下文：SDK 把它从 steering 队列移除时会再次发 queue_update。
      if (event.type === "queue_update" && request.steer) {
        const delivered = request.steer.markDelivered(event.steering);
        for (let i = 0; i < delivered; i++) {
          request.onSteerStatus?.("delivered");
        }
      }
      if (event.type === "message_update" || event.type === "tool_execution_start" ||
          event.type === "tool_execution_end" || event.type === "compaction_start" ||
          event.type === "compaction_end") {
        markActivity();
      }
      if (event.type === "compaction_start") {
        // 扩展的 compact-start 事件通常已先到，那次已经发过带原因与窗口的提示；
        // 没有就是 SDK 自己发起的压缩（如手动），补一条通用文案。
        const streamId = pendingCompact?.id ?? `context-${++contextEventSeq}`;
        if (!pendingCompact) {
          emitContextStream({ id: streamId, text: contextNoticeText(noticeLanguage, "start") });
        }
        activeCompaction = {
          streamId,
          reason: event.reason,
          startedAt: performance.now(),
          before: pendingCompact?.before,
          traceId: trace
            ? this.startTrace(trace, "context", "context.compact", "", null, {
                input: JSON.stringify({
                  phase: "start",
                  reason: event.reason,
                  id: streamId,
                  trigger: pendingCompact?.trigger ?? null,
                  before: pendingCompact?.before ?? null,
                }),
              })
            : undefined,
        };
        return;
      }
      if (event.type === "compaction_end") {
        const active = activeCompaction;
        activeCompaction = undefined;
        const pending = pendingCompact;
        pendingCompact = undefined;
        const before = active?.before ?? pending?.before ?? null;
        const result = event.result;
        const language = noticeLanguage;
        const failed = event.aborted || !result;
        if (!failed && result) lastCompactionSummary = redactSensitiveText(result.summary);
        this.store?.recordContextMetric("compaction", 1);
        if (active?.reason === "threshold" || event.reason === "threshold") {
          this.store?.recordContextMetric("compaction_threshold", 1);
        } else if (active?.reason === "overflow" || event.reason === "overflow") {
          this.store?.recordContextMetric("compaction_overflow", 1);
        }
        emitContextStream({
          id: active?.streamId ?? `context-${++contextEventSeq}`,
          text: failed
            ? contextNoticeText(language, "failed")
            : contextNoticeText(language, "end", result.tokensBefore, result.estimatedTokensAfter),
        });
        const details = JSON.stringify({
          phase: "end",
          reason: active?.reason ?? event.reason,
          aborted: event.aborted,
          willRetry: event.willRetry,
          trigger: active?.reason ? { reason: active.reason } : null,
          before,
          after: result
            ? {
                tokens: result.estimatedTokensAfter ?? null,
                summary: result.summary,
                firstKeptEntryId: result.firstKeptEntryId,
              }
            : null,
          ...(event.errorMessage ? { error: event.errorMessage } : {}),
        });
        const duration = active ? performance.now() - active.startedAt : 0;
        if (active?.traceId !== undefined) {
          this.finishTrace(active.traceId, failed ? "failed" : "succeeded", duration, undefined, undefined,
            failed ? event.errorMessage ?? "context compaction aborted" : undefined, details);
        } else if (trace) {
          const traceId = this.startTrace(trace, "context", "context.compact", "", null, { input: details });
          if (traceId !== undefined) this.finishTrace(traceId, failed ? "failed" : "succeeded", duration);
        }
        return;
      }
      // 工具入参缓存仍由本订阅维护：hook 与循环检测在同一次回调的后半段读取。
      // 展示用的流桥接已抽到 createStreamBridgeExtension，那里有独立缓存。
      if (event.type === "tool_execution_start") {
        streamToolInputs.set(event.toolCallId, event.args);
      } else if (event.type === "tool_execution_end") {
        endedToolArgs = streamToolInputs.get(event.toolCallId) ?? null;
        streamToolInputs.delete(event.toolCallId);
      }
      if (event.type === "message_end" && event.message.role === "assistant") {
        finishRequestTimer();
        lastAssistantError = event.message.stopReason === "error" || event.message.stopReason === "aborted"
          ? event.message.errorMessage ?? `model request ${event.message.stopReason}`
          : undefined;
      }
      if (!trace) return;
      if (event.type === "message_start" && event.message.role === "assistant") {
        const round = ++currentRound;
        const startedAt = performance.now();
        const contextEntries = session.sessionManager.buildContextEntries();
        const currentContextEntryIds = new Set(contextEntries.map((entry) => entry.id));
        const contextReset = !hasRecordedContext ||
          [...recordedContextEntryIds].some((id) => !currentContextEntryIds.has(id));
        const newContextEntries = contextReset
          ? contextEntries
          : contextEntries.filter((entry) => !recordedContextEntryIds.has(entry.id));
        const traceId = this.startTrace(
          trace,
          "llm",
          trace.taskType,
          `${providerLabel}/${event.message.responseModel ?? event.message.model}`,
          // 图片 Base64 绝不进轨迹；只留文件名/类型/字节数元数据。
          modelCallCount === 0 ? JSON.stringify({
            ...request,
            images: request.images?.map(({ filename, mimeType, data }) => ({
              filename, mimeType, bytes: Buffer.byteLength(data, "base64"),
            })),
          }) : null,
          {
            round,
            input: JSON.stringify({
              contextMode: "delta",
              contextReset,
              ...(contextReset ? { systemPrompt: session.systemPrompt } : {}),
              messages: newContextEntries,
            }),
          },
        );
        modelCallCount++;
        if (traceId !== undefined) {
          const requestTiming = pendingRequestTiming;
          pendingRequestTiming = undefined;
          activeModelCall = { traceId, startedAt, round, ...requestTiming };
          recordedContextEntryIds.clear();
          for (const entry of contextEntries) recordedContextEntryIds.add(entry.id);
          hasRecordedContext = true;
        }
      } else if (event.type === "message_update" && event.message.role === "assistant") {
        if (activeModelCall && activeModelCall.firstTokenMs === undefined && hasGeneratedOutput(event.assistantMessageEvent)) {
          activeModelCall.firstTokenAt = performance.now();
          activeModelCall.firstTokenMs = activeModelCall.firstTokenAt -
            (activeModelCall.requestStartedAtMono ?? activeModelCall.startedAt);
        }
      } else if (event.type === "message_end" && event.message.role === "assistant") {
        const message = event.message;
        // 模型一旦产出工具调用就可能已执行外部写入；无论执行事件是否到达都禁止整轮重试。
        if (!activeModelCall) return;
        cacheReadTokens += message.usage.cacheRead ?? 0;
        cacheWriteTokens += message.usage.cacheWrite ?? 0;
        const failed = message.stopReason === "error" || message.stopReason === "aborted";
        const endedAt = performance.now();
        const durationMs = activeModelCall.requestStartedAtMono === undefined
          ? message.durationMs ?? endedAt - activeModelCall.startedAt
          : endedAt - activeModelCall.requestStartedAtMono;
        const generationDurationMs = activeModelCall.firstTokenAt === undefined
          ? undefined
          : Math.max(0, endedAt - activeModelCall.firstTokenAt);
        this.finishTrace(
          activeModelCall.traceId,
          failed ? "failed" : "succeeded",
          durationMs,
          message.usage.input,
          message.usage.output,
          failed ? message.errorMessage ?? `model request ${message.stopReason}` : undefined,
          JSON.stringify({
            content: message.content.filter((part) => part.type === "text" || part.type === "toolCall"),
            stopReason: message.stopReason,
          }),
          activeModelCall.firstTokenMs,
          generationDurationMs,
          activeModelCall.requestStartedAt,
          activeModelCall.responseHeadersMs,
        );
        activeModelCall = undefined;
      } else if (event.type === "tool_execution_start") {
        const traceId = this.startTrace(trace, "tool", event.toolName, "", JSON.stringify(event.args), {
          round: currentRound || undefined,
          input: JSON.stringify(event.args),
          schema: JSON.stringify(session.getToolDefinition(event.toolName)?.parameters ?? null),
        });
        if (traceId !== undefined) {
          activeTools.set(event.toolCallId, { traceId, startedAt: performance.now() });
        }
        if (this.hooks) {
          void callAsyncHook(this.hooks.toolBefore, {
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            input: event.args,
            scope: trace?.scope,
            attempt: trace?.attempt,
          }).catch((error: unknown) => console.warn("tool before hook failed", { error: errorMessage(error) }));
        }
      } else if (event.type === "tool_execution_end") {
        const active = activeTools.get(event.toolCallId);
        if (!active) return;
        if (this.hooks) {
          void callAsyncHook(this.hooks.toolAfter, {
            toolName: event.toolName,
            toolCallId: event.toolCallId,
            input: JSON.stringify(endedToolArgs) ?? null,
            output: event.result,
            status: event.isError ? "failed" : "succeeded",
            durationMs: event.durationMs ?? performance.now() - active.startedAt,
            scope: trace?.scope,
            attempt: trace?.attempt,
          }).catch((error: unknown) => console.warn("tool after hook failed", { error: errorMessage(error) }));
        }
        this.finishTrace(
          active.traceId,
          event.isError ? "failed" : "succeeded",
          event.durationMs ?? performance.now() - active.startedAt,
          undefined,
          undefined,
          event.isError ? JSON.stringify(event.result, null, 2) : undefined,
          JSON.stringify(event.result),
        );
        activeTools.delete(event.toolCallId);
      }
    });
    /** 外部取消信号到达时中止当前会话；在 finally 里统一解绑。 */
    const abort = () => {
      void session.abort();
    };
    signal?.addEventListener("abort", abort, { once: true });
    // 无响应看门狗：等待首响应期间定期推送进度提示，超过阈值直接中止本轮。
    const stallMs = config.agent.responseStallTimeout;
    const stallSeconds = Math.round(stallMs / 1000);
    const waitingId = `waiting-${request.conversationId ?? "turn"}`;
    let lastNoticeSecond = 0;
    const stallTimer = stallMs > 0
      ? setInterval(() => {
          // 有工具在跑时不判 stall：模型的"沉默"是等工具结果，而工具自身有 timeout。
          if (runningToolCount > 0) {
            markActivity();
            return;
          }
          const idleMs = performance.now() - lastActivityAt;
          if (idleMs >= stallMs) {
            // 与单次请求空闲超时统一为 TimeoutError，让「无输出」与「请求空闲」
            // 都归入 timed_out 终态，而不是因阈值竞态在 failed / timed_out 间摇摆。
            stallController.abort(new TimeoutError("model response stall", stallMs,
              noticeLanguage === "zh-CN"
                ? `模型超过 ${stallSeconds} 秒无输出，已中止本轮`
                : `No model output for ${stallSeconds}s; the turn was aborted`));
            return;
          }
          const idleSeconds = Math.floor(idleMs / 1000);
          if (idleSeconds >= 5 && idleSeconds - lastNoticeSecond >= 10) {
            lastNoticeSecond = idleSeconds;
            emitContextStream({
              id: waitingId,
              text: responseWaitNoticeText(noticeLanguage, idleSeconds, stallSeconds),
            });
            try {
              request.onDeadlineDelta?.({
                id: waitingId,
                limitMs: stallMs,
                remainingMs: Math.max(0, stallMs - idleMs),
                kind: "stall",
              });
              if (wallLimitMs > 0) {
                request.onDeadlineDelta?.({
                  id: `wall-${request.turnId ?? "turn"}`,
                  limitMs: wallLimitMs,
                  remainingMs: Math.max(0, wallLimitMs - (Date.now() - wallStartedAt)),
                  kind: "wall",
                });
              }
            } catch (error) {
              console.warn("deadline stream callback failed", { error: errorMessage(error) });
            }
          }
        }, 1_000)
      : undefined;
    /**
     * 成功、超时、取消或报错都把已积累的会话条目落盘：下一轮用当前提示词重建系统消息，
     * 只恢复真实的 tool_use/tool_result 链，让中断后仍能接着做而不是只靠文本摘要。
     */
    const persistSessionEntries = (): void => {
      if (!sessionKey && !subagentSessionId) return;
      try {
        const manager = session.sessionManager;
        const header = manager.getHeader();
        if (!header) return;
        // 只持久化活动分支；超限时保留压缩点与最近消息链，而不是放弃整个会话。
        const bounded = boundSessionEntries(
          header as unknown as Parameters<typeof boundSessionEntries>[0],
          stripImageContent(manager.getBranch() as unknown as readonly SessionEntryLike[]),
          maxPersistedSessionBytes,
        );
        if (bounded.entries.length > 0) {
          if (subagentSessionId) {
            this.store?.saveSubagentSessionEntries(subagentSessionId, JSON.stringify(bounded.entries), request.headSha);
          } else {
            this.store?.saveConversationSessionEntries(sessionKey!, JSON.stringify(bounded.entries), request.headSha);
          }
          try {
            request.onCheckpointDelta?.({
              id: `checkpoint-${request.turnId ?? sessionKey}`,
              ...(request.headSha ? { sha: request.headSha } : {}),
              at: new Date().toISOString(),
            });
          } catch (error) {
            console.warn("checkpoint stream callback failed", { error: errorMessage(error) });
          }
          if (bounded.truncated) {
            console.warn("conversation session bounded to persistence limit", {
              conversationId: sessionKey,
              dropped: bounded.dropped,
              maxBytes: maxPersistedSessionBytes,
            });
          }
        } else {
          console.warn("conversation session entry exceeds persistence limit", {
            conversationId: sessionKey, maxBytes: maxPersistedSessionBytes,
          });
        }
      } catch (error) {
        console.warn("persist conversation session failed", {
          conversationId: sessionKey, error: errorMessage(error),
        });
      }
    };
    try {
      await session.bindExtensions({});
      if (signal?.aborted) throw new Error(
        signal.reason instanceof Error ? signal.reason.message : "Pi agent run was aborted",
      );
      // 图片作为本轮用户消息的多模态内容注入；data 必须是裸 Base64，SDK 自己拼 data URL。
      await session.prompt(request.userPrompt, request.images?.length
        ? { images: request.images.map(({ data, mimeType }) => ({ type: "image", data, mimeType })) }
        : undefined);
      // 硬预算熔断优先于「半截文本」判断：它已经有自己的终态与可续跑点。
      if (hardStopError) throw hardStopError;
      // 外部取消优先：中止后的半截文本不能当作完成结果。
      if (signal?.aborted) throw new Error(
        signal.reason instanceof Error ? signal.reason.message : "Pi agent run was aborted",
      );
      // 服务端报错（含上下文超限）时 `prompt()` 不抛出，必须显式上抛，否则会返回历史回复
      // 并让上层的「去掉历史重试一次」失效。
      if (lastAssistantError) throw new Error(lastAssistantError);
      const content = session.getLastAssistantText()?.trim();
      if (!content) throw new EmptyCompletionError();
      const usage = session.getSessionStats().tokens;
      // 轮末兜底：模型忽略了 nudge 或窗口越线时，由宿主自己写摘要并折叠一次。
      await forceFoldIfNeeded();
      // ACP 折叠产生的摘要复用为滚动摘要，避免 Runner 再调一次模型做同样的事。
      if (acpEngine && acpLastSummary) {
        lastCompactionSummary = redactSensitiveText(acpLastSummary);
        this.store?.recordContextMetric("compaction", 1);
      }
      return {
        content,
        model: `${providerLabel}/${model.id}`,
        usage: {
          inputTokens: usage.input,
          outputTokens: usage.output,
          totalTokens: usage.total,
          cacheReadTokens,
          cacheWriteTokens,
        },
        ...(lastCompactionSummary ? { compactionSummary: lastCompactionSummary } : {}),
      };
    } catch (error) {
      if (activeModelCall) {
        const endedAt = performance.now();
        const durationMs = endedAt - activeModelCall.startedAt;
        const generationDurationMs = activeModelCall.firstTokenAt === undefined
          ? undefined
          : Math.max(0, endedAt - activeModelCall.firstTokenAt);
        this.finishTrace(
          activeModelCall.traceId,
          "failed",
          durationMs,
          undefined,
          undefined,
          errorMessage(error),
          undefined,
          activeModelCall.firstTokenMs,
          generationDurationMs,
          activeModelCall.requestStartedAt,
          activeModelCall.responseHeadersMs,
        );
        activeModelCall = undefined;
      }
      // abort 会让 SDK 抛出通用错误；熔断与超时原因必须优先，否则终态退化成普通 failed。
      const abortReason = signal?.aborted && signal.reason instanceof Error ? signal.reason : undefined;
      throw hardStopError ?? abortReason ?? error;
    } finally {
      // 失败路径同样留下续跑点；必须在 session.dispose() 之前读取会话条目。
      persistSessionEntries();
      signal?.removeEventListener("abort", abort);
      unsubscribe();
      if (stallTimer) clearInterval(stallTimer);
      finishRequestTimer();
      void dispatcher.close();
      if (activeModelCall) {
        const endedAt = performance.now();
        const durationMs = endedAt - activeModelCall.startedAt;
        const generationDurationMs = activeModelCall.firstTokenAt === undefined
          ? undefined
          : Math.max(0, endedAt - activeModelCall.firstTokenAt);
        this.finishTrace(
          activeModelCall.traceId,
          "failed",
          durationMs,
          undefined,
          undefined,
          "model request did not complete",
          undefined,
          activeModelCall.firstTokenMs,
          generationDurationMs,
          activeModelCall.requestStartedAt,
          activeModelCall.responseHeadersMs,
        );
      }
      for (const active of activeTools.values()) {
        this.finishTrace(active.traceId, "failed", performance.now() - active.startedAt);
      }
      session.dispose();
    }
  }

  /** 记录一条轨迹的开始；没有存储或写入失败时返回 undefined，不影响主流程。 */
  private startTrace(
    trace: TraceContext,
    kind: TraceKind,
    name: string,
    model = "",
    rawContent: string | null = null,
    details: { round?: number; input?: string | null; schema?: string | null } = {},
  ): number | undefined {
    if (!this.store) return undefined;
    try {
      return this.store.startTrace(
        trace.scope,
        trace.attempt,
        kind,
        name.slice(0, 128),
        model.slice(0, 256),
        rawContent,
        details,
      );
    } catch (error) {
      console.warn("record event trajectory start failed", {
        scope: trace.scope,
        kind,
        name: name.slice(0, 128),
        error: errorMessage(error),
      });
      return undefined;
    }
  }

  /** 用终态与用量补全一条轨迹；写入失败只记日志，不改变模型执行结果。 */
  private finishTrace(
    traceId: number | undefined,
    status: "succeeded" | "failed",
    durationMs: number,
    inputTokens?: number,
    outputTokens?: number,
    errorDetail?: string,
    output?: string,
    firstTokenMs?: number,
    generationDurationMs?: number,
    requestStartedAt?: string,
    responseHeadersMs?: number,
  ): void {
    if (!this.store || traceId === undefined) return;
    try {
      this.store.finishTrace(
        traceId,
        status,
        durationMs,
        inputTokens,
        outputTokens,
        errorDetail,
        output,
        firstTokenMs,
        generationDurationMs,
        requestStartedAt,
        responseHeadersMs,
      );
    } catch (error) {
      console.warn("record event trajectory completion failed", {
        traceId,
        status,
        error: errorMessage(error),
      });
    }
  }
}
