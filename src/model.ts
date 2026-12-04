/** 需要模型调用的任务类型：Server 内联执行的对话轮次。 */
export const modelTaskTypes = ["conversation"] as const;
/** 模型任务类型，由 `modelTaskTypes` 派生，新增取值只需改常量。 */
export type ModelTaskType = (typeof modelTaskTypes)[number];

/** 在边界处校验外部字符串是否为已知模型任务类型。 */
export function isModelTaskType(value: string): value is ModelTaskType {
  return modelTaskTypes.some((type) => type === value);
}

/** 消息的生命周期状态；插话消息同样以 completed 留存。 */
export type ConversationMessageStatus = "queued" | "running" | "completed" | "failed";

/** 对话轮次的执行状态；由 Server 内联执行，不经过事件队列。 */
export const conversationTurnStatuses = [
  "queued",
  "running",
  "completed",
  "failed",
  "timed_out",
  "budget_exhausted",
  "stale",
  "cancelled",
] as const;
/** 对话轮次状态，由 `conversationTurnStatuses` 派生。 */
export type ConversationTurnStatus = (typeof conversationTurnStatuses)[number];

/** 在边界处校验外部字符串是否为已知对话轮次状态。 */
export function isConversationTurnStatus(value: string): value is ConversationTurnStatus {
  return conversationTurnStatuses.some((status) => status === value);
}

/**
 * 对话模式：决定该对话允许的能力。
 *
 * 对话统一为可读可写：既能读取仓库，也能读取并按用户明确要求写入 GitLab。
 * 保留显式的模式字段是为了让 `conversationCapabilities` 继续作为能力的唯一来源，
 * 新增模式必须同时在存储、执行与界面三处接线。
 */
export const conversationModes = ["gitlab"] as const;
/** 对话模式，由 `conversationModes` 派生。 */
export type ConversationMode = (typeof conversationModes)[number];

/** 新建对话默认使用的模式。 */
export const defaultConversationMode: ConversationMode = "gitlab";

/** 在边界处校验外部字符串是否为已知对话模式。 */
export function isConversationMode(value: string): value is ConversationMode {
  return conversationModes.some((mode) => mode === value);
}

/** 某一对话模式允许的能力；执行与界面都以此为唯一依据。 */
export interface ConversationCapabilities {
  /** 该模式执行的执行步骤名，写入执行记录并展示在轨迹中。 */
  workflowStep: string;
  /** 是否允许仓库写入类工具（打补丁、提交、推送）。 */
  repositoryWrite: boolean;
  /** 是否允许向 GitLab 发布评论、更新 Issue/MR 与关闭它们。 */
  gitlabWrite: boolean;
  /** 是否开放绑定当前 worktree 的 Git 工具集（含提交与写入会话 ref）。 */
  gitToolset: boolean;
}

/** 由模式派生能力；新增模式时这里会因缺少分支而编译失败，强制补齐声明。 */
export function conversationCapabilities(mode: ConversationMode): ConversationCapabilities {
  switch (mode) {
    case "gitlab":
      return { workflowStep: "workflow.gitlab_conversation", repositoryWrite: false, gitlabWrite: true, gitToolset: true };
    default: {
      const exhaustive: never = mode;
      throw new Error(`unhandled conversation mode: ${String(exhaustive)}`);
    }
  }
}

/** 轨迹归属：每条对话轨迹都属于一个轮次。 */
export interface TraceScope {
  /** 该轨迹条目所属的对话轮次 ID。 */
  turnId: string;
  /** 子代理运行 ID；有值时该轨迹属于子代理侧链，不混进父轮主轨迹。 */
  subAgentRunId?: string;
}

/** 模型生成内容的语言；控制台按界面语言传入，服务端缺省使用运行时配置。 */
export type ResponseLanguage = "en" | "zh-CN";

/** 任务清单中单步的状态；done 的步骤不删除，便于汇报进度。 */
export type PlanStepStatus = "pending" | "in_progress" | "completed";

/** 任务清单中的一步。 */
export interface PlanStep {
  /** 步骤描述。 */
  text: string;
  /** 步骤当前状态。 */
  status: PlanStepStatus;
}

/** 会话的任务清单：跨轮持久化，模型可更新步骤状态。 */
export interface ConversationPlan {
  /** 有序的步骤列表。 */
  steps: PlanStep[];
  /** 清单最近更新时间。 */
  updatedAt: string;
}

/** 模型思考等级；与 Pi SDK 的 ThinkingLevel 取值一致，前端不依赖 SDK 类型。 */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** 全部思考等级，供界面下拉与边界校验共用。 */
export const thinkingLevels: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** 在边界处校验未知值是否为合法思考等级。 */
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (thinkingLevels as readonly string[]).includes(value);
}

/** 会话列表与详情共用的摘要字段，对应 conversations 表的一行。 */
export interface ConversationSummary {
  /** 会话 ID。 */
  id: string;
  /** 由模型生成的对话标题；尚未生成时为空字符串。 */
  title: string;
  /** 绑定的 GitLab 项目 ID。 */
  projectId: number;
  /** 项目命名空间名称，展示用。 */
  projectName: string;
  /** 会话绑定的目标分支。 */
  targetBranch: string;
  /** 该对话的模式；决定允许的能力（当前统一为可读可写的 `gitlab`）。 */
  mode: ConversationMode;
  /**
   * 会话当前与远端同步到的提交，也是本地未发布改动的基线。
   * 只 commit 时保持不变（改动仍处于「未发布」状态）；成功 publish 到目标分支后前进到该提交。
   */
  baseSha: string;
  /**
   * 基线所在的分支。目标分支上时可在新轮次跟随远端快照；
   * 功能分支上则保持基线，否则下一轮会退回目标分支而丢掉发布进度。
   */
  baseBranch: string;
  /** 会话创建时间。 */
  createdAt: string;
  /** 会话最近更新时间。 */
  updatedAt: string;
  /** 该对话的轮次总数（每条助手回复对应一轮）。 */
  turnCount: number;
  /** 最近一轮的状态；尚无轮次时为空。 */
  lastTurnStatus: ConversationTurnStatus | null;
  /** 是否已归档；归档的对话默认不出现在列表里。 */
  archived: boolean;
  /** 拥有该会话的本地用户 ID。 */
  ownerUserId: string;
}

/**
 * 助手回复期间的一次工具调用摘要，供对话列表直接展示该轮读过哪些文件、
 * 调用是否成功以及耗时，无需再跳到轨迹标签。参数沿用轨迹的脱敏与限长结果。
 */
export interface ConversationToolCall {
  /** 工具名。 */
  name: string;
  /** 工具执行状态。 */
  status: TraceStatus;
  /** 工具调用参数（脱敏后的 JSON 文本）；未记录时为空。 */
  input: string | null;
  /** 工具返回结果（脱敏且限长后）；展开调用时与参数一起展示。 */
  output?: string | null;
  /** 工具执行耗时（毫秒）。 */
  durationMs: number | null;
}

/**
 * 落库的对话过程条目：按发生顺序记录每轮思考、模型的中间回复与工具调用。
 * 最终回答已存于消息的 `content`，这里不再重复保存；思考只在本次会话的流里出现，
 * 但只要产生了文本就会随轮次落库，刷新页面后仍能在过程块里看到。
 */
export type ConversationProcessEntry =
  | { kind: "thinking"; text: string; durationMs?: number }
  | { kind: "text"; text: string }
  | { kind: "context"; id: string; text: string }
  | { kind: "interjection"; text: string }
  | { kind: "scheduleCard"; card: ScheduledTaskCard }
  | {
      kind: "tool";
      id?: string;
      name: string;
      input: string | null;
      status: TraceStatus;
      durationMs: number | null;
      /** 工具返回结果（脱敏且限长后），随过程快照落库，供刷新后展开查看。 */
      output?: string | null;
      /** run_command 的脱敏输出，随过程快照落库，供刷新后回放终端（chunk 已拼接为完整文本）。 */
      execOutput?: {
        stdout: string;
        stderr: string;
        exitCode?: number | null;
        aborted?: boolean;
        reason?: string;
        truncated?: boolean;
      };
    };

/** 消息里的附件快照：只存展示所需字段，不依赖附件表后续是否还存在。 */
export interface ConversationMessageAttachment {
  /** 附件 ID。 */
  id: string;
  /** 原始文件名。 */
  filename: string;
  /** 附件 MIME 类型。 */
  mime: string;
  /** 文件字节数。 */
  sizeBytes: number;
}

/** 对话中的一条消息，含用户提问与助手回复；插话作为特殊 kind 留在消息表里。 */
export interface ConversationMessage {
  /** 消息 ID。 */
  id: string;
  /** 消息角色；assistant 消息对应一轮回复。 */
  role: "user" | "assistant";
  /** 普通消息或运行中执行中的插话；插话不单独成轮，展示在所属轮次的过程里。 */
  kind: "message" | "interjection";
  /** 消息正文。 */
  content: string;
  /** 消息生命周期状态。 */
  status: ConversationMessageStatus;
  /** 随这条用户消息上传的附件快照；落库时留存，后续附件被删也能显示文件名。 */
  attachments: ConversationMessageAttachment[];
  /** 助手回复对应的轮次 ID；用户消息为空。 */
  turnId: string | null;
  /** 生成该消息时固定的分支头。 */
  headSha: string;
  /** 消息创建时间。 */
  createdAt: string;
  /** 消息最近更新时间。 */
  updatedAt: string;
  /** 助手回复所对应轮次的终态；用户消息与未执行回复为空。 */
  turnStatus: ConversationTurnStatus | null;
  /** 助手回复对应轮次已记录的轨迹条目数，供界面提示「有轨迹可看」。 */
  traceCount: number;
  /** 助手回复对应轮次已记录的执行步骤数。 */
  stepCount: number;
  /** 生成这条回复时使用的模型名称。 */
  model: string;
  /** 助手回复对应轮次的端到端耗时；未结束或无法计算时为空。 */
  durationMs: number | null;
  /** 已记录成功模型调用的输出速度（tokens/s）；无有效样本时为空。 */
  tps: number | null;
  /** 本轮缓存命中率（0–100）；供应商未报告缓存读写时为空。 */
  cacheHitRate: number | null;
  /** 命中率分母与分子，供界面提示明细；未报告时为空。 */
  cacheTokens: { input: number; read: number; write: number } | null;
  /** 助手回复已记录的工具调用摘要，按调用时间排序；用户消息为空数组。 */
  toolCalls: ConversationToolCall[];
  /** 该轮落库的过程条目（思考、中间回复、工具调用），按发生顺序排列。 */
  process: ConversationProcessEntry[];
  /** 模型附带并经服务端校验的下一步建议，点击后填入输入框。 */
  suggestions: string[];
}

/** 会话摘要加上该会话的全部消息。 */
export interface Conversation extends ConversationSummary {
  /** 按时间升序的消息列表。 */
  messages: ConversationMessage[];
}

/** 用户偏好：按用户保存在服务端，换设备登录后仍然生效。 */
export type UserLocaleMode = "system" | "en" | "zh-CN";
/** 主题偏好：跟随系统 / 浅色 / 深色。 */
export type UserThemeMode = "system" | "light" | "dark";

/** 用户个人偏好，按用户保存在服务端。 */
export interface UserPreferences {
  /** 界面语言模式。 */
  localeMode: UserLocaleMode;
  /** 主题模式。 */
  themeMode: UserThemeMode;
  /** 滚动长回答时是否把当前用户提问吸顶。 */
  stickyQuestion: boolean;
}

/** 会话反馈的处理状态：待处理 → 处理中 → 已解决。 */
export type ConversationFeedbackStatus = "pending" | "in_progress" | "resolved";

/** 反馈列表筛选项；unresolved 表示尚未解决（待处理 + 处理中）。 */
export type ConversationFeedbackFilter = ConversationFeedbackStatus | "unresolved";

/** 用户从会话列表提交的 BUG 反馈，固定记录提交时的会话与轮次。 */
export interface ConversationFeedback {
  /** 反馈 ID。 */
  id: string;
  /** 提交反馈时所在会话。 */
  conversationId: string;
  /** 提交反馈时所在轮次。 */
  turnId: string;
  /** 提交用户 ID。 */
  userId: string;
  /** 提交时的用户名快照，避免管理员列表依赖用户表变更。 */
  username: string;
  /** 反馈正文。 */
  content: string;
  /** 处理状态。 */
  status: ConversationFeedbackStatus;
  /** 管理员的处理备注。 */
  note: string;
  /** 提交时间。 */
  createdAt: string;
  /** 最近处理时间。 */
  updatedAt: string;
}

/** 供 Agent 回查当前会话历史的轮次摘要；序号按轮次创建顺序从 1 开始。 */
export interface AgentTurnSummary {
  /** 从 1 开始的轮次序号。 */
  index: number;
  /** 轮次 ID。 */
  turnId: string;
  /** 轮次终态。 */
  status: ConversationTurnStatus;
  /** 轮次创建时间。 */
  createdAt: string;
  /** 用户提问（有界截断）。 */
  request: string;
  /** 最终回答摘要（有界截断）。 */
  answer: string;
  /** 请求或回答是否被截断。 */
  truncated: boolean;
}

/** 单轮详情：请求、最终回复、真实工具证据与有界过程记录。 */
export interface AgentTurnDetail {
  /** 从 1 开始的轮次序号。 */
  index: number;
  /** 轮次 ID。 */
  turnId: string;
  /** 轮次终态。 */
  status: ConversationTurnStatus;
  /** 轮次创建时间。 */
  createdAt: string;
  /** 用户提问（有界截断）。 */
  request: string;
  /** 最终回答摘要（有界截断）。 */
  answer: string;
  /** 真实工具证据（最多 12 条）的紧凑列表。 */
  tools: Array<{ name: string; status: string; input: string; output: string }>;
  /** 过程笔记与中间文本（有界）。 */
  notes: string[];
  /** 任一有界字段是否被截断。 */
  truncated: boolean;
}

/** 流式工具调用：与落库的摘要同形，但带调用 ID，供界面按发生顺序穿插展示。 */
export interface ConversationStreamTool {
  /** 工具调用 ID。 */
  id: string;
  /** 工具名。 */
  name: string;
  /** 脱敏后的调用参数。 */
  input: string | null;
  /** 执行状态。 */
  status: TraceStatus;
  /** 执行耗时（毫秒）。 */
  durationMs: number | null;
  /** 工具结束时的返回结果；与输入一样脱敏限长，供展开时查看。 */
  output?: string | null;
}

/**
 * 子代理实时活动：工具调用、正文片段或用户补充。
 * `id` 在同一子代理内稳定，后续事件用同 id 覆盖（如工具从 running 变为 completed）。
 */
export interface ConversationSubagentStep {
  id: string;
  kind: "tool" | "text" | "steer";
  text: string;
  status?: "running" | "completed" | "failed";
  at: number;
}

/** 一次子代理运行的持久化记录，刷新后用于恢复 UI 卡片与审计。 */
export interface SubagentRun {
  id: string;
  conversationId: string;
  turnId: string;
  name: string;
  status: "running" | "completed" | "failed" | "cancelled";
  task: string;
  result?: string;
  error?: string;
  steps: ConversationSubagentStep[];
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
}

/** 上下文通知：稳定标识加可读文本，瞬态等待提示也走这里。 */
export type ConversationStreamContext = { id: string; text: string };

/**
 * 「模型响应较慢」这类等待提示是瞬态状态：助手消息底部的等待指示器已经在展示同一信息。
 * 它不应进入按发生顺序排列的时间线，否则会把连续的助手正文/工具过程切开。
 */
export function isTransientContextNotice(id: string): boolean {
  return id.startsWith("waiting-");
}

/** 计划任务的调度类型：一次性到点执行一次后置为完成，或按 cron 循环。 */
export type ScheduleKind = "once" | "cron";
/** 计划任务状态：启用 / 暂停 / 一次性已完成。 */
export type ScheduledTaskStatus = "active" | "paused" | "done";

/**
 * 定时执行的任务：到点把 prompt 作为一轮普通对话消息交给 ConversationRunner。
 * 任务属于某个用户，执行时用该用户的 OAuth 令牌，绝不回退全局凭据。
 */
export interface ScheduledTask {
  /** 8 字符短 ID，便于在对话里口播与取消。 */
  id: string;
  /** 任务拥有者；执行时用其 OAuth 令牌。 */
  ownerUserId: string;
  /** 在哪个对话里执行；首版绑定现有对话。 */
  conversationId: string;
  /** 到点作为对话消息发送的内容。 */
  prompt: string;
  /** 调度类型。 */
  kind: ScheduleKind;
  /** 5 段 cron（kind=cron 时非空）；kind=once 时为空。 */
  cron: string;
  /** IANA 时区；首版固定 UTC，字段先预留。 */
  timezone: string;
  /** 一次性任务的触发时间；循环任务用 cron 推导。 */
  runAt: string;
  /** 下一次触发时间。 */
  nextRunAt: string;
  /** 任务状态。 */
  status: ScheduledTaskStatus;
  /** 循环任务的过期时间，到点最后执行一次后删除。 */
  expiresAt: string;
  /** 最近一次触发时间。 */
  lastRunAt: string;
  /** 最近一次执行的终态文本。 */
  lastStatus: string;
  /** 最近一次执行的错误信息。 */
  lastError: string;
  /** 创建时间。 */
  createdAt: string;
  /** 最近更新时间。 */
  updatedAt: string;
}

/** 计划任务在对话里自定义渲染用的结构化卡片；字段来自服务端落库结果，不由模型生成。 */
export interface ScheduledTaskCardItem {
  /** 任务短 ID。 */
  id: string;
  /** 任务内容。 */
  prompt: string;
  /** 调度类型。 */
  kind: ScheduledTask["kind"];
  /** cron 表达式。 */
  cron: string;
  /** 一次性触发时间。 */
  runAt: string;
  /** 时区。 */
  timezone: string;
  /** 下次触发时间。 */
  nextRunAt: string;
  /** 任务状态文本。 */
  status: string;
}

/** 计划任务的三类结构化卡片：创建、列表与取消结果。 */
export type ScheduledTaskCard =
  | { type: "created"; task: ScheduledTaskCardItem }
  | { type: "list"; tasks: ScheduledTaskCardItem[] }
  | { type: "cancelled"; taskId: string; found: boolean };

/** 计划任务附带其所在对话的仓库/分支上下文，供运维台展示与跳转。 */
export interface ScheduledTaskView extends ScheduledTask {
  /** 任务所属对话绑定的项目名称。 */
  projectName: string;
  /** 任务所属对话的目标分支。 */
  targetBranch: string;
  /** 任务所属对话的标题。 */
  conversationTitle: string;
}

/** 一次任务触发的执行记录。 */
export interface ScheduledTaskRun {
  /** 执行记录自增 ID。 */
  id: number;
  /** 所属任务 ID。 */
  taskId: string;
  /** 开始时间。 */
  startedAt: string;
  /** 结束时间。 */
  finishedAt: string;
  /** 执行终态。 */
  status: string;
  /** 执行时生成的对话轮次 ID。 */
  turnId: string;
  /** 错误信息，成功时为空。 */
  error: string;
}

/** 新建对话时尚无会话 ID，先按用户存草稿；创建对话后认领为正式附件。 */
export interface DraftUpload {
  /** 草稿附件 ID。 */
  id: string;
  /** 所属用户 ID。 */
  ownerUserId: string;
  /** 原始文件名。 */
  filename: string;
  /** 附件 MIME 类型。 */
  mime: string;
  /** 文件字节数。 */
  sizeBytes: number;
  /** 相对 storage.root 的路径。 */
  storagePath: string;
  /** 内容哈希。 */
  sha256: string;
  /** 创建时间。 */
  createdAt: string;
}

/**
 * 用户上传的附件：落盘在 storage/uploads/<conversationId>/ 下，不进入 worktree。
 * 作为会话级只读根暴露给模型，文本用 read_file、图片用 view_image 按需读取。
 */
export interface ConversationUpload {
  /** 附件 ID。 */
  id: string;
  /** 所属会话 ID。 */
  conversationId: string;
  /** 上传者 ID。 */
  ownerUserId: string;
  /** 原始文件名（仅展示，不参与落盘路径）。 */
  filename: string;
  /** 附件 MIME 类型。 */
  mime: string;
  /** 文件字节数。 */
  sizeBytes: number;
  /** 相对 storage.root 的路径，绝不把用户提供的路径拼进去。 */
  storagePath: string;
  /** 内容哈希。 */
  sha256: string;
  /** 创建时间。 */
  createdAt: string;
}

/** 会话附件的跨轮引用：挂只读根需要文件本身，来源信息用于给模型生成紧凑索引。 */
export interface ConversationUploadRef {
  /** 附件本体，含只读根所需的存储路径。 */
  upload: ConversationUpload;
  /** 上传该附件的轮次；本轮附件由调用方单独展示，不进历史索引。 */
  turnId: string;
  /** 该轮用户请求的有界摘要，供模型判断附件是否与当前问题相关。 */
  request: string;
}

/** 排队等待下一轮执行的补充消息；顺序由 position 决定，不依赖创建时间。 */
export interface ConversationFollowUp {
  /** 排队消息 ID。 */
  id: string;
  /** 所属会话 ID。 */
  conversationId: string;
  /** 消息正文。 */
  content: string;
  /** 队列顺序。 */
  position: number;
  /** 加入队列时间。 */
  createdAt: string;
}

/** 长任务的结构化进度；同一 id 的后续事件替换前面的展示。 */
export interface ConversationProgress {
  /** 进度标识，同一 id 的后续事件替换展示。 */
  id: string;
  /** 当前模型轮次。 */
  round: number;
  /** 已执行工具调用数。 */
  toolCalls: number;
  /** 已生成输出 token 数。 */
  outputTokens: number;
  /** 已耗时（毫秒）。 */
  elapsedMs: number;
  /** 最大轮次预算。 */
  maxRounds?: number;
  /** 输出 token 预算。 */
  maxOutputTokens?: number;
  /** 工具调用预算。 */
  maxToolCalls?: number;
  /** 当日 token 预算剩余比例（0–1），未设置预算时省略。 */
  dailyTokenRemainingRatio?: number;
  /** 当日费用预算剩余比例（0–1），未设置预算时省略。 */
  dailyCostRemainingRatio?: number;
}

/**
 * 对话轮次的流式事件，经 SSE 推送给 Agent 控制台。
 *
 * 助手正文在落库之前先按增量推送：`reset` 表示模型开始新一轮输出（工具调用之后
 * 可能重新生成正文），界面应丢弃上一轮的临时文本；`text` 是该轮**已累计**的正文，
 * 而不是本次新增的片段，因此客户端漏掉若干事件后仍能凭最新一条自愈。
 * `thinking` 与 `tool` 事件按真实发生顺序穿插推送，界面据此把每次思考与紧接着的
 * 工具调用排成一条时间线，而不是把所有工具调用堆在最终回答下面。
 */
export type ConversationStreamEvent =
  | { type: "text"; reset: boolean; text: string }
  | { type: "thinking"; reset: boolean; text: string; durationMs?: number }
  | { type: "tool"; tool: ConversationStreamTool }
  /**
   * 命令输出增量：execId 为工具调用 ID；chunk 逐段追加，done 时带终态。
   * 输出在服务端已脱敏并按字节上限截断。
   */
  | {
      type: "exec";
      execId: string;
      stream: "stdout" | "stderr";
      chunk: string;
      done?: boolean;
      exitCode?: number | null;
      aborted?: boolean;
      reason?: string;
      truncated?: boolean;
    }
  | { type: "context"; context: ConversationStreamContext }
  /** 轮次进度：模型轮次、工具调用、输出 token 与预算上限。 */
  | { type: "progress"; progress: ConversationProgress }
  /** 子代理生命周期；同一 id 的后续事件替换展示。 */
  | {
      type: "subagent";
      subagent: {
        id: string;
        /** 所属轮次；刷新后用它把运行记录放回对应助手消息。 */
        turnId: string;
        name: string;
        status: "running" | "completed" | "failed" | "cancelled";
        task: string;
        result?: string;
        error?: string;
        durationMs?: number;
        /** 最近的有界活动轨迹；同一 id 的后续事件整体覆盖前面的数组。 */
        steps?: ConversationSubagentStep[];
      };
    }
  /** 无进展截止时间；剩余时间归零前模型仍有活动就安全。 */
  | {
      type: "deadline";
      deadline: {
        id: string;
        limitMs: number;
        remainingMs: number;
        /** stall=无响应倒计时；wall=单轮墙钟硬顶。 */
        kind?: "stall" | "wall";
      };
    }
  /** 可续跑检查点已落盘（会话条目与基线 SHA）。 */
  | { type: "checkpoint"; checkpoint: { id: string; sha?: string; at: string } }
  /** 插话状态：queued=已接收，等当前工具轮结束；delivered=已进入模型上下文。 */
  | { type: "interjection"; turnId: string; status: "queued" | "delivered"; text: string }
  /** 计划任务工具的结构化结果，供对话里渲染可跳转的自定义卡片。 */
  | { type: "scheduled_task_card"; card: ScheduledTaskCard }
  /** 排队列表发生变化；只带数量，正文由详情接口按需拉取。 */
  | { type: "queue"; count: number }
  | { type: "done"; status: ConversationTurnStatus; error?: string };

/**
 * 对话详情：在列表摘要与消息之外，附带该对话的系统提示词。
 *
 * 提示词由响应语言与对话模式派生，与执行器真正下发给模型的一致；服务端在详情响应中
 * 现算，因此尚未执行过任何轮次的新对话也能查看。
 */
export interface ConversationDetail extends Conversation {
  /** 按响应语言与对话模式现算的系统提示词。 */
  systemPrompt: string;
  /** 子代理运行记录；刷新后用它恢复已结束卡片的轨迹与结果。 */
  subagentRuns?: SubagentRun[];
}

/**
 * 单轮对话的完整记录：把一轮助手回复背后的轮次状态、轨迹与执行步骤汇总到一起，
 * 使 Agent 控制台可以直接在对话内查看该轮的轨迹，而无需跳到事件详情页。
 */
export interface ConversationTurn {
  /** 所属会话 ID。 */
  conversationId: string;
  /** 该轮助手回复的消息 ID。 */
  messageId: string;
  /** 该轮的独立记录 ID。 */
  turnId: string;
  /** 轮次终态。 */
  status: ConversationTurnStatus;
  /** 该轮用户提问的原文。 */
  request: string;
  /** 本轮固定的分支头。 */
  headSha: string;
  /** 该轮已被领取执行的次数；由 Server 内联执行时累加。 */
  attemptCount: number;
  /** 创建时间。 */
  createdAt: string;
  /** 最近更新时间。 */
  updatedAt: string;
  /** 最后一条错误文本。 */
  lastError: string;
  /** 该轮落库的过程条目，与对话详情里的过程块同源。 */
  process: ConversationProcessEntry[];
  /** 轮次状态迁移记录。 */
  timeline: ConversationTurnTransition[];
  /** 该轮轨迹条目。 */
  trajectory: TraceEntry[];
  /** 该轮执行步骤。 */
  events: ExecutionStep[];
}

/** Web 端维护的模型供应商：一个 Base URL 与凭据，下面挂多个模型。 */
export interface ModelProvider {
  /** 供应商 ID。 */
  id: string;
  /** 展示名称。 */
  name: string;
  /** API 根地址。 */
  baseUrl: string;
  /** 仅用于内部连接与保存；接口一律不回显原文。 */
  apiKey: string;
  /** 空字符串代表系统级供应商；否则为所属用户 ID。 */
  ownerUserId: string;
  /** 创建时间。 */
  createdAt: string;
  /** 最近更新时间。 */
  updatedAt: string;
}

/** 用户选择的模型；未选择时回退到系统当前模型。 */
export interface UserModelSelection {
  /** 用户 ID。 */
  userId: string;
  /** 供应商 ID。 */
  providerId: string;
  /** 模型 ID。 */
  modelId: string;
  /** 最近选择时间。 */
  updatedAt: string;
}

/** 新增或编辑供应商的请求体。 */
export interface ModelProviderInput {
  /** 展示名称。 */
  name: string;
  /** API 根地址。 */
  baseUrl: string;
  /** API Key；留空表示保留已保存值。 */
  apiKey: string;
}

/** 供应商下的一个模型；全局只有一个处于使用中。 */
export interface ProviderModel {
  /** 模型 ID。 */
  id: string;
  /** 所属供应商 ID。 */
  providerId: string;
  /** 模型名。 */
  name: string;
  /** 上下文窗口 token 数。 */
  contextWindow: number;
  /** 最大输出 token 数。 */
  maxOutputTokens: number;
  /** 该模型是否支持图片输入；决定是否把附件作为多模态内容发送。 */
  supportsVision: boolean;
  /** 是否为当前全局使用中的模型。 */
  active: boolean;
  /** 创建时间。 */
  createdAt: string;
  /** 最近更新时间。 */
  updatedAt: string;
}

/** 新增或编辑模型的请求体。 */
export interface ProviderModelInput {
  /** 模型名。 */
  name: string;
  /** 上下文窗口 token 数。 */
  contextWindow: number;
  /** 最大输出 token 数。 */
  maxOutputTokens: number;
  /** 是否支持图片输入。 */
  supportsVision?: boolean;
}

/** 供应商及其模型，供控制台一次读取完整列表。 */
export interface ModelProviderDetails extends ModelProvider {
  /** 该供应商下的模型列表。 */
  models: ProviderModel[];
}

/**
 * 管理员在运维台添加的对话技能：唯一来源是 SKILL.md 文档，
 * 其余字段由 frontmatter 解析后冗余返回，方便列表与补全菜单直接使用。
 */
export interface ConversationSkill {
  /** 技能 ID。 */
  id: string;
  /** 完整 SKILL.md（YAML frontmatter + Markdown 正文）。 */
  document: string;
  /** 技能名（来自 frontmatter）。 */
  name: string;
  /** 技能简介。 */
  description: string;
  /** SKILL.md 正文（不含 frontmatter）。 */
  content: string;
  /** 许可证字段。 */
  license: string;
  /** 兼容性字段。 */
  compatibility: string;
  /** frontmatter 里的自定义元数据。 */
  metadata: Record<string, string>;
  /** 规范实验字段；Corvex 不据此放宽授权，仅作为配置保存。 */
  allowedTools: string;
  /** metadata.corvex-enabled !== "false" */
  enabled: boolean;
  /** metadata.corvex-quick-action === "true" */
  quickAction: boolean;
  /** metadata.corvex-quick-label；缺省时界面回退到 description。 */
  quickLabel: string;
  /** 系统种子技能：可编辑、可停用，但不可删除。 */
  isSystem: boolean;
  /** 创建时间。 */
  createdAt: string;
  /** 最近更新时间。 */
  updatedAt: string;
  /** 磁盘技能与锁文件的校验状态；旧接口返回的技能均为 tracked。 */
  status: SkillStatus;
  /** 技能声明的固定命令；命令字符串来自技能文档，不接受模型提供的内容。 */
  commands: SkillCommand[];
  /** metadata.corvex-commands-enabled === "true"，默认关闭。 */
  commandsEnabled: boolean;
  /** 是否从模型可见的技能目录里隐藏（frontmatter.disable-model-invocation）。 */
  disableModelInvocation: boolean;
  /** 是否允许用户用 `/name` 调用（frontmatter.user-invocable !== false）。 */
  userInvocable: boolean;
  /** SKILL.md 相对技能目录的路径；不在根目录时也可用。 */
  skillFile: string;
  /** frontmatter.when_to_use：模型路由提示。 */
  whenToUse: string;
  /** frontmatter.argument-hint：斜杠补全参数提示。 */
  argumentHint: string;
  /** frontmatter.arguments：命名位置参数。 */
  arguments: string[];
  /** 斜杠命令名；个人同名技能带 me: 前缀，缺省时用 name。 */
  commandName?: string;
  /** 技能来源作用域；仅合并视图返回。 */
  scope?: "global" | "personal";
}

/** 技能可在沙箱/本地后端执行的固定命令，由管理员写在 SKILL.md 的 corvex-commands 里。 */
export interface SkillCommand {
  /** 工具参数里使用的名称，小写字母/数字/连字符。 */
  name: string;
  /** shell 命令字符串；不允许插值用户输入。 */
  command: string;
  /** 展示给模型、用于判断何时执行的说明。 */
  description: string;
  /** 可选，受执行配置上限约束。 */
  timeoutMs?: number;
  /** 可选，受执行配置上限约束。 */
  maxOutputBytes?: number;
  /** 工作目录：worktree（默认）或技能目录（只读挂载）。 */
  cwd?: "worktree" | "skill";
}

/** 磁盘技能相对 skills-lock.json 的状态，语义对齐 npx skills 的 list。 */
export type SkillStatus = "tracked" | "modified" | "untracked" | "missing";

/** 当前使用的模型及其供应商连接参数。 */
export interface ActiveModel {
  /** 供应商连接参数。 */
  provider: ModelProvider;
  /** 当前使用中的模型。 */
  model: ProviderModel;
}

/** 一次 Git 存储清理（CLI、Server 保留任务或启动清扫）的结果记录。 */
export interface StorageCleanupRecord {
  /** 记录 ID。 */
  id: number;
  /** 开始时间。 */
  startedAt: string;
  /** 结束时间。 */
  finishedAt: string;
  /** 触发来源：cli / retention / startup。 */
  source: string;
  /** 是否真正执行了清理。 */
  applied: boolean;
  /** 清理的保留期天数阈值。 */
  olderThanDays: number;
  /** 删除的工作区数量。 */
  removedWorkspaces: number;
  /** 删除的镜像数量。 */
  removedMirrors: number;
  /** 错误信息，成功时为空。 */
  error: string;
}

/** 控制台「仓库信息」用到的只读项目详情，字段来自 GitLab 项目接口。 */
export interface RepositoryDetails {
  /** GitLab 项目 ID。 */
  id: number;
  /** 项目名。 */
  name: string | null;
  /** 命名空间路径。 */
  path_with_namespace: string | null;
  /** 项目描述。 */
  description: string | null;
  /** 默认分支。 */
  default_branch: string | null;
  /** 项目网页地址。 */
  web_url: string | null;
  /** HTTP 克隆地址。 */
  http_url_to_repo: string;
}

/** 会话列表分页结果。 */
export interface ConversationPage {
  /** 当前页的会话摘要。 */
  items: ConversationSummary[];
  /** 符合条件的会话总数。 */
  total: number;
}

/**
 * 合并轨迹里的一段轮次边界：只保留在一条轨迹中划分轮次所需的字段，
 * 轨迹与执行步骤通过各自的 `turnId` 归属到对应分段。
 */
export interface ConversationTurnSegment {
  /** 轮次 ID。 */
  turnId: string;
  /** 轮次终态。 */
  status: ConversationTurnStatus;
  /** 该轮用户提问原文，作为轨迹中的用户消息。 */
  request: string;
  /** 该轮固定的分支头。 */
  headSha: string;
  /** 执行尝试次数。 */
  attemptCount: number;
  /** 创建时间。 */
  createdAt: string;
  /** 最近更新时间。 */
  updatedAt: string;
  /** 最后错误文本。 */
  lastError: string;
}

/**
 * 整段对话的轨迹：把该对话全部轮次的轨迹与执行步骤合并成一条时间线，
 * 并带上按轮分组的边界，供 Agent 控制台默认在一条轨迹里展示所有轮次。
 */
export interface ConversationTurns {
  /** 对话 ID，标识这段轨迹归属。 */
  conversationId: string;
  /** 合并后的轮次分段，按轮次创建时间升序。 */
  turns: ConversationTurnSegment[];
  /** 全部轮次合并后的轨迹，按开始时间升序。 */
  trajectory: TraceEntry[];
  /** 全部轮次合并后的执行步骤，按开始时间升序。 */
  events: ExecutionStep[];
}

/**
 * 单轮对话的用量与耗时汇总，供对话页「统计」标签展示。
 * 时间与用量来自该轮对话的轨迹记录；缺失字段按未记录处理。
 */
export interface ConversationTurnStats {
  /** 该轮助手回复的消息 ID。 */
  messageId: string;
  /** 轮次 ID。 */
  turnId: string;
  /** 轮次终态。 */
  status: ConversationTurnStatus;
  /** 该轮用户提问原文，用于统计表定位。 */
  request: string;
  /** 创建时间。 */
  createdAt: string;
  /** 最近更新时间。 */
  updatedAt: string;
  /** 端到端耗时；未记录时为空。 */
  durationMs: number | null;
  /** 该轮记录的模型调用次数（对话轨迹中 `kind='llm'`）。 */
  modelCalls: number;
  /** 该轮记录的工具调用次数（对话轨迹中 `kind='tool'`）。 */
  toolCalls: number;
  /** 累计输入 token。 */
  inputTokens: number;
  /** 累计输出 token。 */
  outputTokens: number;
}

/** 整个对话的用量与耗时汇总，以及逐轮明细。 */
export interface ConversationStats {
  /** 会话 ID。 */
  conversationId: string;
  /** 助手回复轮次总数。 */
  turnCount: number;
  /** 各终态轮次数量。 */
  completedTurns: number;
  /** 失败轮次数量。 */
  failedTurns: number;
  /** 仍在排队或执行的轮次数量。 */
  activeTurns: number;
  /** 已完成轮次的耗时之和（毫秒）。 */
  totalDurationMs: number;
  /** 已记录耗时的轮次数量，用于计算平均值。 */
  measuredTurns: number;
  /** 累计模型调用次数。 */
  modelCalls: number;
  /** 累计工具调用次数。 */
  toolCalls: number;
  /** 累计输入 token。 */
  inputTokens: number;
  /** 累计输出 token。 */
  outputTokens: number;
  /** 逐轮用量明细。 */
  turns: ConversationTurnStats[];
}

/**
 * 模型生成的标题可能是一段话；按界面语言收敛成一行短标题。
 * 中文最多 20 个字，英文最多 8 个单词。
 */
export function normalizeConversationTitle(raw: string, language: ResponseLanguage): string {
  let title = raw.trim()
    .replace(/^[\s>*#`"'“”‘’]+/, "")
    .split(/\r?\n/, 1)[0]!
    .trim()
    .split(/[。！？!?]/, 1)[0]!
    .replace(/[*`_]/g, "")
    .replace(/[\s`"':：；，,、.]+$/, "")
    .trim();
  if (language === "zh-CN") title = [...title].slice(0, 20).join("");
  else title = title.split(/\s+/).slice(0, 8).join(" ");
  if (!title) title = [...raw.trim()].slice(0, 20).join("");
  return title;
}

/** 新建对话及其首轮请求所需的输入。 */
export interface CreateConversationInput {
  /** 预分配的会话 ID；用于先认领草稿附件再创建会话。省略时由存储层生成。 */
  id?: string;
  /** 拥有该会话的本地用户 ID。 */
  ownerUserId: string;
  /** GitLab 项目 ID。 */
  projectId: number;
  /** 项目展示名。 */
  projectName: string;
  /** 目标分支。 */
  targetBranch: string;
  /** 创建时固定的分支头。 */
  headSha: string;
  /** 派生会话的基线（检查点父提交）；省略时使用 headSha。 */
  baseSha?: string;
  /** 发起操作的用户 ID。 */
  actorId: number;
  /** 首条用户消息正文。 */
  request: string;
  /** 随本轮传入的上传附件 ID；服务端已校验归属，缺省为空。 */
  uploadIds?: string[];
  /** 对话模式；省略时使用 `defaultConversationMode`。 */
  mode?: ConversationMode;
}

/** 轮次的一次状态迁移记录。 */
export interface StatusTransition<S extends string = ConversationTurnStatus> {
  /** 迁移前状态。 */
  from: S;
  /** 迁移后状态。 */
  to: S;
  /** 迁移发生时间。 */
  at: string;
}

/** 对话轮次状态迁移，固定状态集。 */
export type ConversationTurnTransition = StatusTransition<ConversationTurnStatus>;

/** 轨迹条目类别：工具调用、模型调用或上下文事件。 */
export type TraceKind = "tool" | "llm" | "context";
/** 轨迹条目执行状态。 */
export type TraceStatus = "running" | "succeeded" | "failed";

/** 一次 LLM 调用或工具调用的轨迹记录，供时间线与用量统计使用。 */
export interface TraceEntry {
  /** 轨迹自增 ID。 */
  id: number;
  /** 该轨迹条目所属的对话轮次 ID。 */
  turnId: string;
  /** 子代理运行 ID；有值时属于子代理侧链，不在父轮主轨迹里展示。 */
  subAgentRunId?: string;
  /** 轮次尝试序号。 */
  attempt: number;
  /** 模型调用轮次序号。 */
  round: number | null;
  /** 条目类别。 */
  kind: TraceKind;
  /** 工具名或事件名。 */
  name: string;
  /** 执行状态。 */
  status: TraceStatus;
  /** 开始时间。 */
  startedAt: string;
  /** 结束时间，未结束时为空。 */
  finishedAt: string | null;
  /** 耗时（毫秒）。 */
  durationMs: number | null;
  /** 请求开始时间。 */
  requestStartedAt: string | null;
  /** 收到响应头的耗时（毫秒）。 */
  responseHeadersMs: number | null;
  /** 首 token 延迟（毫秒）。 */
  firstTokenMs: number | null;
  /** 生成阶段耗时（毫秒）。 */
  generationDurationMs: number | null;
  /** 实际使用的模型标识。 */
  model: string | null;
  /** 输入 token 数。 */
  inputTokens: number | null;
  /** 输出 token 数。 */
  outputTokens: number | null;
  /** 脱敏后的调用参数。 */
  input: string | null;
  /** 脱敏后的返回结果。 */
  output: string | null;
  /** 工具参数 schema 文本。 */
  schema: string | null;
  /** 原始内容快照（脱敏限长）。 */
  rawContent: string | null;
  /** 错误详情。 */
  errorDetail: string | null;
}

/**
 * 执行步骤的持久化状态。`unknown` 表示副作用可能已生效但未收到回执；
 * `interrupted` 表示步骤因轮次中断而未能正常收尾。
 */
export type ExecutionStepStatus = "running" | "succeeded" | "failed" | "ignored" | "unknown" | "interrupted";

/** 单个对话执行步骤的脱敏追踪记录。 */
export interface ExecutionStep {
  /** 步骤自增 ID。 */
  id: number;
  /** 该步骤所属的对话轮次 ID。 */
  turnId: string;
  /** 轮次尝试序号。 */
  attempt: number;
  /** 步骤名，对应工作流节点。 */
  step: string;
  /** 执行状态。 */
  status: ExecutionStepStatus;
  /** 开始时间。 */
  startedAt: string;
  /** 结束时间。 */
  finishedAt: string | null;
  /** 耗时（毫秒）。 */
  durationMs: number | null;
  /** 脱敏且有大小上限的 JSON 文本；超限时会截断。 */
  input: string | null;
  /** 脱敏且有大小上限的 JSON 文本；超限时会截断。 */
  output: string | null;
  /** 错误详情。 */
  errorDetail: string | null;
}

/** 运维概览：按轮次状态汇总当前活动，供 `/api/ops/overview` 使用。 */
export interface OperationsOverview {
  /** 各轮次状态的数量。 */
  counts: Record<ConversationTurnStatus, number>;
  /** 最早排队轮次的时间。 */
  oldestQueuedAt: string | null;
  /** 会话总数。 */
  conversationCount: number;
}

/** 管理中心「运行中会话」的一项：每条排队或执行中的轮次对应一条。 */
export interface ActiveConversation {
  /** 会话 ID。 */
  conversationId: string;
  /** 会话标题（可能为空）。 */
  title: string;
  /** 项目名称，展示用。 */
  projectName: string;
  /** 目标分支。 */
  targetBranch: string;
  /** 会话拥有者 ID。 */
  ownerUserId: string;
  /** 会话拥有者用户名；用户已删除时为空。 */
  ownerUsername: string;
  /** 当前轮次 ID。 */
  turnId: string;
  /** 当前轮次状态。 */
  status: "queued" | "running";
  /** 用户请求原文（已脱敏并有界截断）。 */
  request: string;
  /** 轮次开始时间。 */
  createdAt: string;
  /** 轮次最近更新时间。 */
  updatedAt: string;
  /** 已被领取执行的次数。 */
  attemptCount: number;
}

/** 按任务类型与结果聚合的模型调用指标。 */
export interface ModelCallMetric {
  /** 任务类型。 */
  taskType: ModelTaskType;
  /** 调用结果。 */
  outcome: "success" | "failure";
  /** 调用次数。 */
  calls: number;
  /** 累计耗时（毫秒）。 */
  durationMs: number;
  /** 累计输入 token。 */
  inputTokens: number;
  /** 累计输出 token。 */
  outputTokens: number;
}

/** 上下文治理计数：按事件类型累计，供概览页观察压缩与裁剪成本。 */
export interface ContextMetric {
  /** 计数事件类型。 */
  key: "compaction" | "compaction_threshold" | "compaction_overflow" | "token_count_real" | "token_count_fallback";
  /** 计数值。 */
  value: number;
}

/** 上下文治理计数的全部键，供初始化与校验使用。 */
export const contextMetricKeys: readonly ContextMetric["key"][] = [
  "compaction",
  "compaction_threshold",
  "compaction_overflow",
  "token_count_real",
  "token_count_fallback",
];

/** 对话轮次创建后返回给调用方的标识。 */
export interface CreatedConversationTurn {
  /** 所属会话 ID。 */
  conversationId: string;
  /** 新建轮次 ID。 */
  turnId: string;
}

/** 对话轮次执行所需的上下文快照；允许的能力由 `mode` 决定。 */
export interface ConversationTurnContext {
  /** 本轮 ID。 */
  turnId: string;
  /** 所属会话 ID。 */
  conversationId: string;
  /** GitLab 项目 ID。 */
  projectId: number;
  /** 项目展示名。 */
  projectName: string;
  /** 目标分支。 */
  targetBranch: string;
  /** 该对话的模式；执行器据此派生工作流步骤名与允许的工具能力。 */
  mode: ConversationMode;
  /** 本轮固定的分支头。 */
  headSha: string;
  /** 操作者 ID。 */
  actorId: number;
  /** 本轮用户请求正文。 */
  request: string;
  /** 当前尝试序号。 */
  attempt: number;
  /**
   * 该轮之前的历史消息，按时间升序；带消息 ID 以便推进摘要边界。
   * 包含失败/取消轮次的助手消息（其内容是进度摘要），使后续追问无需命中「继续」关键词也能接上。
   */
  history: { id: string; role: "user" | "assistant"; content: string; turnId?: string }[];
  /** 该对话已生成的滚动摘要；覆盖 `summary_message_id` 之前的历史。 */
  summary: string | null;
  /** 摘要覆盖到的最后一条消息 ID；为空表示摘要为空。 */
  summaryMessageId: string | null;
}
