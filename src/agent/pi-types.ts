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
import type { SearchHealth } from "./extensions/web-search/health.js";
import type { ExecDelta } from "./extensions/execution/index.js";
import type { SubagentHooks } from "./extensions/subagent/index.js";
import type { ParsedFollowups } from "./extensions/followups/index.js";
import type { ClaimVerificationResult } from "./extensions/claim-verification/index.js";
import type { GoalValidationResult } from "./extensions/goal-validation/index.js";
import type { TaskStateSnapshot } from "./extensions/task-state/index.js";
import type { BackgroundResult } from "./extensions/background-notify/index.js";
import type { SkillCommandCatalog, SkillInstallToolOptions } from "./extensions/skill/index.js";

/**
 * 插话投递结果：
 * handled 已进入当前模型请求；queued 等当前工具轮结束再注入；
 * buffered 会话尚未就绪、暂存在通道里；unavailable 轮次已结束，无法再投递。
 */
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
  /** 由 SDK 的 queue_update 事件驱动：pending 文本减少即视为已送达；返回本次新送达的条目数。 */
  markDelivered(pendingSteering: readonly string[]): number;
}

/** 一次模型调用的输入与回调；Runner 按任务类型选择注入哪些字段。 */
export interface ModelRequest {
  /** 任务类型：对话、标题精炼、定时提醒等，决定注册哪些工具与扩展。 */
  taskType: ModelTaskType;
  /** 已构建好的系统提示词，包含能力说明与仓库、日期等固定上下文。 */
  systemPrompt: string;
  /** 本轮用户请求正文（含注入的进度与附件清单），历史消息单独走 `history`。 */
  userPrompt: string;
  /** 本轮用户可见提示的语言；缺省时回落到全局配置。 */
  responseLanguage?: ResponseLanguage;
  /** 子代理等场景使用的模型名覆盖；缺省时使用当前生效模型。 */
  modelOverride?: string;
  /** 工具目录变化钩子；由 Runner 绑定当前会话的持久化存储。 */
  toolCatalogHooks?: ToolCatalogHooks;
  /** 对话历史，按时间升序，作为独立消息注入；不提供时只发送 `userPrompt`。 */
  history?: {
    /** 消息角色；assistant 消息对应已结束的轮次。 */
    role: "user" | "assistant";
    /** 已脱敏并限长的消息正文。 */
    content: string;
  }[];
  /** 子代理执行钩子；仅顶层轮次提供，超出委派深度后不再派生。 */
  subagentHooks?: SubagentHooks;
  /** 子代理标记：跳过父会话重放，工具集按 `allowedTools` 收窄。 */
  subagent?: {
    /** 子代理名称，用于步骤命名与日志。 */
    name: string;
    /** 本次委派的运行 ID，区分同名子代理的多次调用。 */
    runId: string;
    /** 允许调用的工具名列表；子代理只能使用其中的工具。 */
    allowedTools: readonly string[];
  };
  /** 当前委派深度；0 为顶层轮次。 */
  subagentDepth?: number;
  /** 子代理运行 ID；有值时持久化会话条目，供 resume 恢复。 */
  subagentSessionId?: string;
  /** resume 时从磁盘恢复的会话条目。 */
  subagentSessionEntries?: string;
  /** 本轮固定的分支头；与持久化条目的基线不同时旧工具结果按过期处理。 */
  headSha?: string;
  /** 对话轮次的模式；仅 `taskType === "conversation"` 时使用。 */
  conversationMode?: ConversationMode;
  /** 只发文本、不注册任何工具；用于标题等不应读取仓库的模型调用。 */
  noTools?: boolean;
  /** 对话的本地文件写入能力；由 Runner 限定到当前 worktree 后传入。 */
  fs?: WorkspaceFs;
  /** 当前登录用户的 GitLab 客户端，仅供本轮请求使用。 */
  gitlab?: GitLabClient;
  /** 本会话仍存在的附件，以 `upload://` 只读根提供给模型。 */
  uploads?: {
    /** 附件 ID，对应 `upload://<id>` 根。 */
    id: string;
    /** 附件的内部物理目录，仅服务端使用，绝不进入提示词。 */
    rootPath: string;
  }[];
  /** 本轮图片附件，作为多模态内容随请求发送。 */
  images?: {
    /** 裸 Base64 图像数据，不含 data URI 前缀。 */
    data: string;
    /** 图片 MIME 类型，如 image/png。 */
    mimeType: string;
    /** 展示用的原始文件名。 */
    filename: string;
  }[];
  /** 助手正文的流式回调。 */
  onTextDelta?: (update: {
    /** 为 true 表示新一轮累计文本，客户端应清空旧内容。 */
    reset: boolean;
    /** 当前累计的正文文本。 */
    text: string;
  }) => void;
  /** 助手思考过程的流式回调。 */
  onThinkingDelta?: (update: {
    /** 为 true 表示新一轮累计思考，客户端应清空旧内容。 */
    reset: boolean;
    /** 当前累计的思考文本。 */
    text: string;
    /** SDK 报告的可选思考耗时（毫秒）。 */
    durationMs?: number;
  }) => void;
  /** 工具开始/结束的流式回调，同一调用 ID 会推送多条。 */
  onToolDelta?: (tool: ConversationStreamTool) => void;
  /** 插话状态变化：排队等待当前工具轮结束，或已进入模型上下文。 */
  onSteerStatus?: (status: SteerStatus) => void;
  /** 计划任务工具的结构化结果，用于在时间线里渲染任务卡片。 */
  onScheduleCard?: (card: ScheduledTaskCard) => void;
  /** 命令开始：以 execId 登记独立的停止回调，停止单条命令不取消整轮。 */
  onExecStart?: (execId: string, stop: (reason: string) => void) => void;
  /** 命令结束：按 execId 注销停止回调。 */
  onExecEnd?: (execId: string) => void;
  /** 命令输出增量与终态；终态事件的 `chunk` 为空并带退出码。 */
  onExecDelta?: (delta: ExecDelta) => void;
  /** 上下文压缩或历史裁剪后通知，用于读取最终快照与边界。 */
  onContextDelta?: (context: ConversationStreamContext) => void;
  /** 长任务进度快照，避免用户以为模型卡住。 */
  onProgressDelta?: (progress: ConversationProgress) => void;
  /** 最终回答里下一步建议块的解析结果；`source` 标识原始正文。 */
  onFollowupsParsed?: (result: ParsedFollowups, source: string) => void;
  /** 回答中的事实声明与工具证据比对后的校验结果。 */
  onClaimVerification?: (result: ClaimVerificationResult) => void;
  /** 验收器回复的解析结果；由扩展回传。 */
  onGoalValidation?: (result: GoalValidationResult) => void;
  /** 自动续跑上下文；由 Runner 构造并注入下一轮 system prompt。 */
  continuationPrompt?: string;
  /** 任务交接状态；由 Runner 提供快照与写入实现，扩展在轮末刷新磁盘文件。 */
  taskState?: {
    snapshot: () => TaskStateSnapshot | undefined;
    write: (markdown: string) => Promise<void>;
  };
  /** 上一轮后台 job 的完成结果；由扩展注入 system prompt。 */
  backgroundResults?: readonly BackgroundResult[];
  /** 首轮标题生成上下文；非首轮不提供。 */
  titleContext?: {
    /** 用于生成标题的用户输入（已剥离斜杠指令）。 */
    userRequest: string;
    /** 创建时由输入派生的确定性占位标题，用于判断是否已设置过标题。 */
    deterministicTitle: string;
    /** 当前标题快照，用于避免覆盖派生会话继承或用户设置的标题。 */
    currentTitle: string;
  };
  /** 是否是对话首轮；仅首轮启用标题生成扩展。 */
  isFirstTurn?: boolean;
  /** 标题生成完成后的回写回调，带生成阶段。 */
  onTitle?: (title: string, phase: "start" | "end") => void;
  /** 响应停滞倒计时：等待模型输出时按超时窗口计算剩余时间，供 UI 展示进度。 */
  onDeadlineDelta?: (deadline: {
    /** 倒计时标识，同一段等待期间保持稳定，便于 UI 去重。 */
    id: string;
    /** 停滞超时上限（毫秒）。 */
    limitMs: number;
    /** 剩余时间（毫秒），最小为 0。 */
    remainingMs: number;
    /** stall=无响应倒计时；wall=单轮墙钟硬顶。 */
    kind?: "stall" | "wall";
  }) => void;
  /** 可续跑检查点已落盘。 */
  onCheckpointDelta?: (checkpoint: {
    /** 检查点标识，用于时间线定位。 */
    id: string;
    /** 会话 ref 提交 SHA；未创建提交时省略。 */
    sha?: string;
    /** 检查点时间戳。 */
    at: string;
  }) => void;
  /** GitLab 协作模式下当前对话绑定的项目 ID。 */
  conversationProjectId?: number;
  /** 当前对话 ID，用于把工具调用绑定到会话上下文。 */
  conversationId?: string;
  /** 当前轮次 ID，用于轨迹、审计与检查点归属。 */
  turnId?: string;
  /** 操作者 ID，用于审计事件与提交署名。 */
  actorId?: number;
  /** 绑定当前会话 worktree 的 Git 工具集。 */
  gitTools?: GitToolAdapter;
  /** 是否允许 Git 写工具；为 false 时写操作被拒绝并返回 `deniedGitWriteMessage`。 */
  allowGitWrites?: boolean;
  /** Git 写操作被拒绝时返回给模型的说明，解释为何需用户明确要求。 */
  deniedGitWriteMessage?: string;
  /** 技能安装能力；由 Runner 按会话拥有者注入。 */
  skillInstall?: SkillInstallToolOptions;
  /** 当前会话历史查询工具（`list_turns` / `get_turn`），已固定 conversationId。 */
  turnTools?: TurnToolAdapter;
  /** 技能声明的固定命令目录；`run_skill_command` 只能执行其中的命令。 */
  skillCommandCatalog?: SkillCommandCatalog;
  /** 托管技能根目录及虚拟别名，进入 Pi 发现与 `skill://` 只读根表。 */
  managedSkillRoots?: Array<{
    /** 磁盘上的技能根目录绝对路径。 */
    path: string;
    /** URI 中的根别名，用于 `skill://<alias>/...`。 */
    alias: string;
  }>;
  /** 注入系统提示词的技能元数据；正文不常驻，由模型按需读 `skill://`。 */
  managedSkills?: Array<{
    /** 技能磁盘目录名。 */
    name: string;
    /** 斜杠命令名，用户用 `/<commandName>` 调用。 */
    commandName: string;
    /** 技能简介，常驻模型上下文。 */
    description: string;
    /** 技能入口文件名，相对技能目录。 */
    skillFile: string;
    /** 所属只读根别名，与 `managedSkillRoots` 中的 alias 对应。 */
    alias: string;
    /** 全局共享还是个人私有。 */
    scope: "global" | "personal";
    /** 为 true 时从模型技能目录隐藏，只能通过斜杠命令调用。 */
    disableModelInvocation: boolean;
    /** 仅该技能可调用的工具名，模型侧用逗号分隔的字符串表示。 */
    allowedTools?: string;
  }>;
  /** 共享搜索健康分，由多个会话共用以便按成功率与延迟排序后端。 */
  searchHealth?: SearchHealth;
  /** 轮次内插话通道，用于把用户补充消息送进当前会话。 */
  steer?: SteerChannel;
}

/** 一次模型调用的 token 用量，由 SDK 报告并累加本轮的缓存读写。 */
export interface ModelUsage {
  /** 输入 token；缓存读写 token 不计入此项。 */
  inputTokens: number;
  /** 模型生成的输出 token。 */
  outputTokens: number;
  /** SDK 报告的总 token 数。 */
  totalTokens: number;
  /** 本轮命中缓存的输入 token；缓存 token 不计入 inputTokens。 */
  cacheReadTokens: number;
  /** 本轮写入缓存的 token，供后续轮次复用。 */
  cacheWriteTokens: number;
}

/** 一次模型调用的最终回复与用量。 */
export interface ModelResponse {
  /** 助手正文全文，已按 followups 规则剥离建议块（如有）。 */
  content: string;
  /** 实际提供回复的模型标识，形如“供应商标签/模型 ID”。 */
  model: string;
  /** 本次调用统计到的 token 用量。 */
  usage: ModelUsage;
  /** 本轮若发生压缩，SDK 生成的摘要可直接作为下一轮的滚动摘要。 */
  compactionSummary?: string;
}

/** 轨迹事件的归属信息，用于把 SDK 事件写进正确的轮次与工作区。 */
export interface TraceContext {
  /** 轨迹作用域，标识事件属于哪一轮或哪个任务。 */
  scope: TraceScope;
  /** 当前是第几次尝试，失败重试会递增。 */
  attempt: number;
  /** 任务类型，决定步骤命名与轨迹分类。 */
  taskType: ModelTaskType;
  /** 本轮绑定的 worktree；无仓库上下文的任务可省略。 */
  workspace?: Workspace;
}
