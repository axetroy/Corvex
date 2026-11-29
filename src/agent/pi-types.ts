import type { ResponseLanguage } from "../config/config.js";
import type {
  ConversationMode,
  ConversationProgress,
  ConversationStreamContext,
  ConversationStreamTool,
  ModelTaskType,
  ScheduledTaskCard,
  TraceScope,
} from "../model.js";
import type { Workspace } from "../git/types.js";
import type { GitLabClient } from "../gitlab/client.js";
import type { WorkspaceFs } from "./fs/index.js";
import type { GitToolAdapter } from "./git/common.js";
import type { ToolCatalogHooks } from "./extensions/tool-catalog/index.js";
import type { TurnToolAdapter } from "./extensions/turn-tools/index.js";
import type { SearchHealth } from "./search-health.js";
import type { ExecDelta } from "./extensions/execution/index.js";
import type { SubagentHooks } from "./extensions/subagent/index.js";
import type { ParsedFollowups } from "./extensions/followups/index.js";
import type { ClaimVerificationResult } from "./extensions/claim-verification/index.js";
import type { SkillCommandCatalog, SkillInstallToolOptions } from "./extensions/skill/index.js";

export type SteerDisposition = "handled" | "queued" | "buffered" | "unavailable";

/** 插话状态：等待当前工具轮结束 / 已进入模型上下文。 */
export type SteerStatus = "queued" | "delivered";

/**
 * 轮次内插话通道：会话句柄只在 runSession 内部存在，Runner 通过它把用户的补充
 * 消息送进当前会话，而不必直接接触 Pi SDK 的 session。
 */
export interface SteerChannel {
  /** 会话就绪后绑定投递函数；可重复绑定（上下文超限会在新会话里重试）。 */
  bind(steer: (text: string) => Promise<"handled" | "queued">): void;
  /** 投递一条插话；会话未就绪时缓冲，轮次已结束时返回 unavailable。 */
  send(text: string): Promise<SteerDisposition>;
  /** 轮次终结时关闭并返回尚未投递的缓冲，交给上层降级为排队消息，避免丢失。 */
  close(): readonly string[];
  /** 已投递的文本；上下文超限重试时重新注入新会话，避免补充丢失。 */
  delivered(): readonly string[];
  /** 注册状态回调：排队（等当前工具轮结束）与送达（已进入模型上下文）。 */
  onStatus(listener: (status: SteerStatus) => void): void;
  /** 由 SDK 的 queue_update 事件驱动：pending 文本减少即视为已送达。 */
  markDelivered(pendingSteering: readonly string[]): void;
}

export interface ModelRequest {
  taskType: ModelTaskType;
  systemPrompt: string;
  userPrompt: string;
  /** 本轮用户可见提示的语言；缺省时回落到全局配置。 */
  responseLanguage?: ResponseLanguage;
  /** 工具目录变化钩子；由 Runner 绑定当前会话的持久化存储。 */
  toolCatalogHooks?: ToolCatalogHooks;
  /** 对话历史，按时间升序；不提供时只发送 `userPrompt`。 */
  history?: { role: "user" | "assistant"; content: string }[];
  /** 子代理执行钩子；仅顶层轮次提供。 */
  subagentHooks?: SubagentHooks;
  /** 子代理标记：跳过父会话重放，工具集按 allowedTools 收窄。 */
  subagent?: { name: string; runId: string; allowedTools: readonly string[] };
  /** 当前委派深度；0 为顶层轮次。 */
  subagentDepth?: number;
  /** 本轮固定的分支头；与持久化条目的基线不同时旧工具结果按过期处理。 */
  headSha?: string;
  /** 对话轮次的模式；仅 `taskType === "conversation"` 时使用。 */
  conversationMode?: ConversationMode;
  /** 只发文本、不注册任何工具；用于标题等不应读取仓库的模型调用。 */
  noTools?: boolean;
  /** 对话的本地文件写入能力；由 Runner 限定到当前 worktree 后传入。 */
  fs?: WorkspaceFs;
  /** 当前登录用户的 GitLab 客户端。 */
  gitlab?: GitLabClient;
  /** 本轮上传附件（ID + 内部物理目录）。 */
  uploads?: { id: string; rootPath: string }[];
  /** 本轮图片附件：data 必须是裸 Base64。 */
  images?: { data: string; mimeType: string; filename: string }[];
  /** 助手正文的流式回调。 */
  onTextDelta?: (update: { reset: boolean; text: string }) => void;
  /** 助手思考过程的流式回调。 */
  onThinkingDelta?: (update: { reset: boolean; text: string; durationMs?: number }) => void;
  /** 工具开始/结束的流式回调。 */
  onToolDelta?: (tool: ConversationStreamTool) => void;
  /** 插话状态变化。 */
  onSteerStatus?: (status: SteerStatus) => void;
  /** 计划任务工具的结构化结果。 */
  onScheduleCard?: (card: ScheduledTaskCard) => void;
  /** 命令开始：登记独立停止回调。 */
  onExecStart?: (execId: string, stop: (reason: string) => void) => void;
  /** 命令结束：注销停止回调。 */
  onExecEnd?: (execId: string) => void;
  /** 命令输出增量与终态。 */
  onExecDelta?: (delta: ExecDelta) => void;
  /** 上下文压缩/裁剪通知。 */
  onContextDelta?: (context: ConversationStreamContext) => void;
  /** 长任务进度快照。 */
  onProgressDelta?: (progress: ConversationProgress) => void;
  /** 最终回答的建议块解析结果。 */
  onFollowupsParsed?: (result: ParsedFollowups, source: string) => void;
  /** 未验证声明的校验结果。 */
  onClaimVerification?: (result: ClaimVerificationResult) => void;
  /** 首轮标题精炼的输入与回写。 */
  titleRequest?: string;
  isFirstTurn?: boolean;
  onTitle?: (title: string) => void;
  /** 无进展剩余时间。 */
  onDeadlineDelta?: (deadline: { id: string; limitMs: number; remainingMs: number }) => void;
  /** 可续跑检查点已落盘。 */
  onCheckpointDelta?: (checkpoint: { id: string; sha?: string; at: string }) => void;
  /** GitLab 协作模式下当前对话绑定的项目 ID。 */
  conversationProjectId?: number;
  /** 当前对话 ID / 轮次 ID / 操作者 ID。 */
  conversationId?: string;
  turnId?: string;
  actorId?: number;
  /** 绑定当前会话 worktree 的 Git 工具集。 */
  gitTools?: GitToolAdapter;
  allowGitWrites?: boolean;
  deniedGitWriteMessage?: string;
  /** 技能能力；由 Runner 按会话拥有者注入。 */
  skillInstall?: SkillInstallToolOptions;
  turnTools?: TurnToolAdapter;
  skillCommandCatalog?: SkillCommandCatalog;
  managedSkillRoots?: Array<{ path: string; alias: string }>;
  managedSkills?: Array<{
    name: string;
    commandName: string;
    description: string;
    skillFile: string;
    alias: string;
    scope: "global" | "personal";
    disableModelInvocation: boolean;
    allowedTools?: string;
  }>;
  /** 共享搜索健康分。 */
  searchHealth?: SearchHealth;
  /** 轮次内插话通道。 */
  steer?: SteerChannel;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** 本轮命中缓存的输入 token；缓存 token 不计入 inputTokens。 */
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelResponse {
  content: string;
  model: string;
  usage: ModelUsage;
  /** 本轮若发生压缩，SDK 生成的摘要可直接作为下一轮的滚动摘要。 */
  compactionSummary?: string;
}

export interface TraceContext {
  scope: TraceScope;
  attempt: number;
  taskType: ModelTaskType;
  workspace?: Workspace;
}
