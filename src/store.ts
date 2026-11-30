import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  backup as sqliteBackup,
  DatabaseSync,
} from "node:sqlite";
import type { AuthUser, GitLabIdentity, ManagedUser } from "./app/auth/model.js";
import type { TokenCipher } from "./tokens.js";
import type { ContextSnapshotData } from "./agent/extensions/context-inspect/index.js";
import {
  redactHostPaths,
  redactModelFacingText,
  redactSensitiveText,
  sanitizeSensitiveText,
  sanitizeSensitiveValue,
} from "./redact.js";
import {
  defaultConversationMode,
  isConversationMode,
  isConversationTurnStatus,
  isModelTaskType,
  normalizeConversationTitle,
  type Conversation,
  type ConversationFeedback,
  type ConversationFeedbackFilter,
  type ConversationFeedbackStatus,
  type UserPreferences,
  type ConversationFollowUp,
  type ConversationMessage,
  type ConversationMessageAttachment,
  type ConversationUpload,
  type ConversationUploadRef,
  type DraftUpload,
  type ScheduledTaskCard,
  type ScheduledTask,
  type ScheduledTaskRun,
  type ScheduleKind,
  type ScheduledTaskStatus,
  type ConversationPage,
  type ConversationProcessEntry,
  type ConversationSummary,
  type ConversationToolCall,
  type ConversationTurn,
  type ConversationTurnContext,
  type ConversationStats,
  type ConversationTurnStats,
  type ConversationTurnStatus,
  type CreatedConversationTurn,
  type CreateConversationInput,
  type AgentTurnDetail,
  type AgentTurnSummary,
  type ExecutionStep,
  type ExecutionStepStatus,
  type TraceEntry,
  type TraceKind,
  type TraceStatus,
  type ConversationTurnSegment,
  type StorageCleanupRecord,
  type ActiveModel,
  isThinkingLevel,
  type ThinkingLevel,
  type ConversationPlan,
  type PlanStepStatus,
  type ResponseLanguage,
  type ModelProvider,
  type ModelProviderDetails,
  type ModelProviderInput,
  type UserModelSelection,
  type ProviderModel,
  type ProviderModelInput,
  type ConversationTurnTransition,
  type ConversationTurns,
  type ContextMetric,
  type ModelCallMetric,
  type ModelTaskType,
  type OperationsOverview,
  type StatusTransition,
  type TraceScope,
  type SubagentRun,
} from "./model.js";
import type { StoredSubagentDefinition } from "./agent/extensions/subagent/index.js";

/**
 * 每日模型 token 预算耗尽：带统一标记，让生成层与轮次终态识别为
 * `budget_exhausted`，而不是普通失败（外部写入状态仍按可续跑点保存）。
 */
export class ModelBudgetExceededError extends Error {
  readonly budgetExhausted = true;

  constructor(dailyLimit: number) {
    super(`daily model token budget of ${dailyLimit} tokens would be exceeded`);
    this.name = "ModelBudgetExceededError";
  }
}

/** 任务级续跑的持久化状态；与验收条件同表，按 conversationId 唯一。 */
export interface ConversationContinuationState {
  criteria: string[];
  rounds: number;
  tokens: number;
  status: "active" | "completed" | "stopped";
  reason: string;
}

/** 保留策略裁剪掉的会话摘要；调用方据此逐个触发会话删除 hook 与资源清理。 */
export interface PrunedConversation {
  conversationId: string;
  projectId: number;
  turnIds: string[];
}

/** 已结束的对话轮次状态；仅这些轮次的耗时才算已确定。 */
const terminalConversationTurn = new Set<ConversationTurnStatus>([
  "completed", "failed", "timed_out", "budget_exhausted", "stale", "cancelled",
]);
/** 单条持久化执行轨迹输入或输出允许保存的最大字节数。 */
const maxExecutionPayloadBytes = 64 << 10;
/** 对话列表每条助手回复附带展示的工具调用条数上限，超出只保留最早的调用。 */
const maxConversationToolCalls = 50;
/** 对话列表工具调用参数展示的最大字节数，避免把整段轨迹负载塞进列表接口。 */
const maxConversationToolInputBytes = 2048;
/** 工具输出比参数更长，但仍要限制，避免一条结果占满过程快照。 */
const maxConversationToolOutputBytes = 4096;
/** 单轮对话过程落库的最大条目数；超出时只保留最近的过程，避免长任务撑大数据库。 */
const maxConversationProcessEntries = 400;
/** 单轮对话过程落库的最大字节数；超限时从最早条目开始丢弃。 */
const maxConversationProcessBytes = 256 << 10;
/** 过程条目里单段文本/工具参数的字符上限，按与轨迹相同的规则脱敏后截断。 */
const maxConversationProcessTextChars = 20_000;
const maxConversationProcessInputChars = 8_000;
/** 回放终端的单流输出字符上限：过程快照总限额为 256 KiB，单字段不能无限增长。 */
const maxConversationExecOutputChars = 32_000;
/** 单次对话轮次注入模型上下文的历史消息条数上限，按最近优先截断。 */
/** 滚动摘要的最大字符数，避免摘要本身撑大提示词。 */
const maxConversationSummaryCharacters = 4_000;
/** 模型生成的对话标题最大字符数，避免超长标题破坏列表布局。 */
const maxConversationTitleCharacters = 120;

interface ConversationTurnRow {
  id: string;
  conversation_id: string;
  message_id: string | null;
  user_message_id: string | null;
  status: ConversationTurnStatus;
  request: string;
  head_sha: string;
  actor_id: number;
  attempt_count: number;
  last_error: string;
  process: string;
  created_at: string;
  updated_at: string;
}

function stringColumn(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  if (typeof value !== "string") throw new Error(`SQLite column "${name}" is not text`);
  return value;
}

/** 解析落库里的 ID 数组；坏数据按空数组处理。 */
function parseStoredIds(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function numberColumn(row: Record<string, unknown>, name: string): number {
  const value = row[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`SQLite column "${name}" is not a safe integer`);
  }
  return value;
}

/** 从 Base URL 推导供应商标识，用于迁移旧配置或分类时给供应商起名。 */
function providerName(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** 轨迹归属的轮次 ID；校验为空或超长时抛错。 */
function traceScopeId(scope: TraceScope): string {
  const id = scope.turnId;
  if (!id.trim() || id.length > 256) throw new Error("trace scope ID is invalid");
  return id;
}

/**
 * 对话轮次从创建到最近更新的耗时（毫秒）。仅终态轮次的耗时已确定；
 * 时间缺失或倒序（时钟回拨）时返回 null，避免统计出现负值。
 */
function turnDurationMs(createdAt: string, updatedAt: string, isTerminal: boolean): number | null {
  if (!isTerminal) return null;
  const start = Date.parse(createdAt);
  const end = Date.parse(updatedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

/**
 * 上下文条目的字段结构是固定的：只对文本字段做脱敏，保留 tokens 数值。
 * 不能走 sanitizeSensitiveText 的字段名规则，否则 "tokens" 会被当成凭证字段替换成 [REDACTED]。
 * 体积按整条裁剪，保证落库后始终是合法 JSON。
 */
function serializeContextItems(items: ContextSnapshotData["items"]): string {
  const maxBytes = 128 * 1024;
  const clean = items.map((item) => ({
    category: item.category,
    name: redactSensitiveText(item.name).slice(0, 120),
    tokens: item.tokens,
    preview: redactSensitiveText(item.preview),
  }));
  while (clean.length > 0) {
    const json = JSON.stringify(clean);
    if (Buffer.byteLength(json) <= maxBytes) return json;
    // 条目按时间从旧到新排列；裁剪时丢掉最旧的，保留当前请求相关的最新内容。
    clean.shift();
  }
  return "[]";
}

function serializeTraceValue(value: unknown): string | null {
  if (value === undefined) return null;
  const serialized = JSON.stringify(sanitizeSensitiveValue(value));
  // 轨迹会被 tool-evidence 回灌到提示词，必须连带脱敏宿主绝对路径。
  const safe = redactHostPaths(serialized);
  if (Buffer.byteLength(safe) <= maxExecutionPayloadBytes) return safe;
  const bytes = Buffer.from(safe);
  let previewBytes = maxExecutionPayloadBytes - 1024;
  let truncated = JSON.stringify({
    truncated: true,
    originalBytes: bytes.byteLength,
    preview: bytes.subarray(0, previewBytes).toString("utf8"),
  });
  while (Buffer.byteLength(truncated) > maxExecutionPayloadBytes) {
    previewBytes = Math.floor(previewBytes * 0.9);
    truncated = JSON.stringify({
      truncated: true,
      originalBytes: bytes.byteLength,
      preview: bytes.subarray(0, previewBytes).toString("utf8"),
    });
  }
  return truncated;
}

/**
 * 清洗调用方预先序列化好的轨迹文本：先按结构/文本脱敏，再做统一限长。
 * startTrace/finishTrace 的入参都是字符串，若不在这里兜底，敏感字段名的
 * 键值规则就完全失效（JSON 字符串里的 `"token":"..."` 不是裸 key=value）。
 */
function sanitizeTraceString(value: string | null): string | null {
  if (value === null) return null;
  const sanitized = redactHostPaths(sanitizeSensitiveText(value));
  if (Buffer.byteLength(sanitized) <= maxExecutionPayloadBytes) return sanitized;
  return serializeTraceValue(sanitized);
}

/**
 * 净化并限长对话过程条目：与轨迹共用同一套凭证脱敏规则，
 * 工具参数再按字段过滤，避免把密钥或整段文件读进过程快照。
 */
function sanitizeConversationProcess(entries: readonly ConversationProcessEntry[]): ConversationProcessEntry[] {
  const clean = entries.slice(-maxConversationProcessEntries).map((entry): ConversationProcessEntry => {
    if (entry.kind === "tool") {
      return {
        ...entry,
        name: redactSensitiveText(entry.name).slice(0, 512),
        input: entry.input ? redactModelFacingText(entry.input).slice(0, maxConversationProcessInputChars) : null,
        ...(entry.output ? { output: redactModelFacingText(entry.output).slice(0, maxConversationToolOutputBytes) } : {}),
      };
    }
    if (entry.kind === "scheduleCard") {
      // 卡片字段都来自落库结果，只需对自由文本做脱敏与限长。
      const cleanCard = { ...entry.card };
      if (cleanCard.type === "created") {
        cleanCard.task = { ...cleanCard.task, prompt: redactModelFacingText(cleanCard.task.prompt).slice(0, 2_000) };
      } else if (cleanCard.type === "list") {
        cleanCard.tasks = cleanCard.tasks.map((task) => ({
          ...task, prompt: redactModelFacingText(task.prompt).slice(0, 2_000),
        }));
      }
      return { ...entry, card: cleanCard };
    }
    return { ...entry, text: redactModelFacingText(entry.text).slice(0, maxConversationProcessTextChars) };
  });
  let serialized = JSON.stringify(clean);
  while (Buffer.byteLength(serialized) > maxConversationProcessBytes && clean.length > 1) {
    clean.shift();
    serialized = JSON.stringify(clean);
  }
  return JSON.parse(serialized) as ConversationProcessEntry[];
}

/** 从 SQLite 文本读取过程条目；损坏或形状不认识的条目直接丢弃，不让列表接口失败。 */
/** 读取落库的下一步建议：只接受字符串数组并限长，损坏数据按空处理。 */
function parseStoredSuggestions(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 200)
      .slice(0, 5);
  } catch {
    return [];
  }
}

/**
 * 读取落库的命令输出：只接受已知形状，按与轨迹相同的规则脱敏并限长，
 * 损坏字段直接忽略，避免回放路径绕过过程快照的脱敏与大小边界。
 */
function readStoredExecOutput(value: unknown): NonNullable<Extract<ConversationProcessEntry, { kind: "tool" }>["execOutput"]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.stdout !== "string" || typeof raw.stderr !== "string") return undefined;
  const tooLong = raw.stdout.length > maxConversationExecOutputChars || raw.stderr.length > maxConversationExecOutputChars;
  return {
    stdout: redactModelFacingText(raw.stdout).slice(0, maxConversationExecOutputChars),
    stderr: redactModelFacingText(raw.stderr).slice(0, maxConversationExecOutputChars),
    ...(raw.exitCode === null || typeof raw.exitCode === "number" ? { exitCode: raw.exitCode } : {}),
    ...(typeof raw.aborted === "boolean" ? { aborted: raw.aborted } : {}),
    ...(typeof raw.reason === "string" ? { reason: redactModelFacingText(raw.reason).slice(0, 200) } : {}),
    ...(typeof raw.truncated === "boolean" ? { truncated: raw.truncated } : {}),
    ...(tooLong ? { truncated: true } : {}),
  };
}

/** 读取落库的计划任务卡片；字段逐项校验，旧数据里形状不符的直接忽略。 */
function readStoredScheduleCard(value: unknown): ScheduledTaskCard | undefined {
  if (!value || typeof value !== "object") return undefined;
  const card = value as Record<string, unknown>;
  const isItem = (item: unknown): item is Extract<ScheduledTaskCard, { type: "created" }>["task"] => {
    if (!item || typeof item !== "object") return false;
    const row = item as Record<string, unknown>;
    return typeof row.id === "string" && typeof row.prompt === "string" &&
      (row.kind === "once" || row.kind === "cron") && typeof row.cron === "string" &&
      typeof row.runAt === "string" && typeof row.timezone === "string" &&
      typeof row.nextRunAt === "string" && typeof row.status === "string";
  };
  if (card.type === "created" && isItem(card.task)) return { type: "created", task: card.task };
  if (card.type === "list" && Array.isArray(card.tasks) && card.tasks.every(isItem)) {
    return { type: "list", tasks: card.tasks };
  }
  if (card.type === "cancelled" && typeof card.taskId === "string" && typeof card.found === "boolean") {
    return { type: "cancelled", taskId: card.taskId, found: card.found };
  }
  return undefined;
}

function readConversationProcess(raw: string): ConversationProcessEntry[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((value): ConversationProcessEntry[] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const entry = value as Record<string, unknown>;
    if ((entry.kind === "thinking" || entry.kind === "text") && typeof entry.text === "string") {
      return [{ kind: entry.kind, text: entry.text }];
    }
    if (entry.kind === "context" && typeof entry.id === "string" && typeof entry.text === "string") {
      return [{ kind: "context", id: entry.id, text: entry.text }];
    }
    if (entry.kind === "interjection" && typeof entry.text === "string") {
      return [{ kind: "interjection", text: entry.text }];
    }
    if (entry.kind === "scheduleCard") {
      const card = readStoredScheduleCard(entry.card);
      return card ? [{ kind: "scheduleCard", card }] : [];
    }
    if (
      entry.kind === "tool" && typeof entry.name === "string" &&
      (entry.status === "running" || entry.status === "succeeded" || entry.status === "failed")
    ) {
      const execOutput = readStoredExecOutput(entry.execOutput);
      return [{
        kind: "tool",
        ...(typeof entry.id === "string" ? { id: entry.id } : {}),
        name: entry.name,
        input: typeof entry.input === "string" ? entry.input : null,
        ...(typeof entry.output === "string" ? { output: entry.output } : {}),
        status: entry.status,
        durationMs: typeof entry.durationMs === "number" ? entry.durationMs : null,
        ...(execOutput ? { execOutput } : {}),
      }];
    }
    return [];
  }).slice(-maxConversationProcessEntries);
}

function readConversationTurnRow(row: Record<string, unknown> | undefined): ConversationTurnRow | undefined {
  if (!row) return undefined;
  const status = stringColumn(row, "status");
  if (!isConversationTurnStatus(status)) throw new Error(`SQLite conversation turn status "${status}" is invalid`);
  const nullableId = (name: string): string | null => {
    const value = row[name];
    if (value !== null && value !== undefined && typeof value !== "string") {
      throw new Error(`SQLite column "${name}" is not text or null`);
    }
    return typeof value === "string" ? value : null;
  };
  return {
    id: stringColumn(row, "id"),
    conversation_id: stringColumn(row, "conversation_id"),
    message_id: nullableId("message_id"),
    user_message_id: nullableId("user_message_id"),
    status,
    request: stringColumn(row, "request"),
    head_sha: stringColumn(row, "head_sha"),
    process: stringColumn(row, "process"),
    actor_id: numberColumn(row, "actor_id"),
    attempt_count: numberColumn(row, "attempt_count"),
    last_error: stringColumn(row, "last_error"),
    created_at: stringColumn(row, "created_at"),
    updated_at: stringColumn(row, "updated_at"),
  };
}

function readModelCallMetric(row: Record<string, unknown>): ModelCallMetric {
  const taskType = stringColumn(row, "taskType");
  if (!isModelTaskType(taskType)) throw new Error(`SQLite model metric task type "${taskType}" is invalid`);
  const outcome = stringColumn(row, "outcome");
  if (outcome !== "success" && outcome !== "failure") {
    throw new Error(`SQLite model metric outcome "${outcome}" is invalid`);
  }
  return {
    taskType,
    outcome,
    calls: numberColumn(row, "calls"),
    durationMs: numberColumn(row, "durationMs"),
    inputTokens: numberColumn(row, "inputTokens"),
    outputTokens: numberColumn(row, "outputTokens"),
  };
}

function readTrace(row: Record<string, unknown>): TraceEntry {
  const kind = stringColumn(row, "kind");
  if (kind !== "tool" && kind !== "llm" && kind !== "context") throw new Error(`SQLite event trace kind "${kind}" is invalid`);
  const status = stringColumn(row, "status");
  if (status !== "running" && status !== "succeeded" && status !== "failed") {
    throw new Error(`SQLite event trace status "${status}" is invalid`);
  }
  const nullableNumber = (name: string): number | null => {
    const value = row[name];
    return value === null ? null : numberColumn(row, name);
  };
  const nullableString = (name: string): string | null => {
    const value = row[name];
    if (value !== null && typeof value !== "string") {
      throw new Error(`SQLite column "${name}" is not text or null`);
    }
    return value;
  };
  return {
    id: numberColumn(row, "id"),
    turnId: stringColumn(row, "turn_id"),
    ...(row.sub_agent_run_id ? { subAgentRunId: String(row.sub_agent_run_id) } : {}),
    attempt: numberColumn(row, "attempt"),
    round: nullableNumber("round"),
    kind,
    name: stringColumn(row, "name"),
    status,
    startedAt: stringColumn(row, "started_at"),
    finishedAt: nullableString("finished_at"),
    durationMs: nullableNumber("duration_ms"),
    requestStartedAt: nullableString("request_started_at"),
    responseHeadersMs: nullableNumber("response_headers_ms"),
    firstTokenMs: nullableNumber("first_token_ms"),
    generationDurationMs: nullableNumber("generation_duration_ms"),
    model: nullableString("model"),
    inputTokens: nullableNumber("input_tokens"),
    outputTokens: nullableNumber("output_tokens"),
    input: nullableString("trace_input"),
    output: nullableString("trace_output"),
    schema: nullableString("trace_schema"),
    rawContent: nullableString("raw_content"),
    errorDetail: nullableString("error_detail"),
  };
}

function readExecutionStep(row: Record<string, unknown>): ExecutionStep {
  const status = stringColumn(row, "status");
  if (!(["running", "succeeded", "failed", "ignored", "unknown", "interrupted"] as string[]).includes(status)) {
    throw new Error(`SQLite execution event status "${status}" is invalid`);
  }
  const nullableString = (name: string): string | null => {
    const value = row[name];
    if (value !== null && typeof value !== "string") {
      throw new Error(`SQLite column "${name}" is not text or null`);
    }
    return value;
  };
  const nullableNumber = (name: string): number | null => {
    const value = row[name];
    return value === null ? null : numberColumn(row, name);
  };
  return {
    id: numberColumn(row, "id"),
    turnId: stringColumn(row, "turn_id"),
    attempt: numberColumn(row, "attempt"),
    step: stringColumn(row, "step"),
    status: status as ExecutionStepStatus,
    startedAt: stringColumn(row, "started_at"),
    finishedAt: nullableString("finished_at"),
    durationMs: nullableNumber("duration_ms"),
    input: nullableString("input_json"),
    output: nullableString("output_json"),
    errorDetail: nullableString("error_detail"),
  };
}

export class AppStore {
  private readonly db: DatabaseSync;

  private constructor(private readonly path: string, db: DatabaseSync) {
    this.db = db;
  }

  static async open(path: string): Promise<AppStore> {
    if (!path) throw new Error("database path is required");
    if (path !== ":memory:") await mkdir(dirname(resolve(path)), { recursive: true });
    const db = new DatabaseSync(path, {
      enableForeignKeyConstraints: true,
      timeout: 5000,
    });
    db.exec("PRAGMA journal_mode = WAL");
    const store = new AppStore(path, db);
    store.migrate();
    return store;
  }

  close(): void {
    this.db.close();
  }

  ping(): void {
    this.db.prepare("SELECT 1").get();
  }

  /** 运维总览：按对话轮次状态汇总当前活动。 */
  operationsOverview(): OperationsOverview {
    const counts: Record<ConversationTurnStatus, number> = {
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
      timed_out: 0,
      budget_exhausted: 0,
      stale: 0,
      cancelled: 0,
    };
    const rows = this.db
      .prepare("SELECT status, COUNT(*) AS count FROM conversation_turns GROUP BY status")
      .all() as { status: string; count: number }[];
    for (const row of rows) {
      if (!isConversationTurnStatus(row.status)) {
        throw new Error(`SQLite conversation turn status "${row.status}" is invalid`);
      }
      counts[row.status] = row.count;
    }
    const oldest = this.db
      .prepare("SELECT created_at FROM conversation_turns WHERE status='queued' ORDER BY created_at ASC LIMIT 1")
      .get() as { created_at: string } | undefined;
    const conversationCount = (this.db.prepare("SELECT COUNT(*) AS count FROM conversations").get() as { count: number }).count;
    return {
      counts,
      oldestQueuedAt: oldest?.created_at ?? null,
      conversationCount,
    };
  }

  modelCallMetrics(): ModelCallMetric[] {
    return this.db
      .prepare(
        `SELECT task_type AS taskType, outcome, calls, duration_ms AS durationMs,
         input_tokens AS inputTokens, output_tokens AS outputTokens
         FROM model_call_metrics ORDER BY task_type, outcome`,
      )
      .all()
      .map(readModelCallMetric);
  }

  recordModelCall(
    taskType: ModelTaskType,
    outcome: "success" | "failure",
    durationMs: number,
    inputTokens: number,
    outputTokens: number,
  ): void {
    if (!isModelTaskType(taskType)) throw new Error(`unsupported model call task type "${taskType}"`);
    if (!["success", "failure"].includes(outcome)) {
      throw new Error(`unsupported model call outcome "${outcome}"`);
    }
    if (durationMs < 0 || inputTokens < 0 || outputTokens < 0) {
      throw new Error("model call metrics cannot be negative");
    }
    this.db
      .prepare(
        `INSERT INTO model_call_metrics
         (task_type, outcome, calls, duration_ms, input_tokens, output_tokens)
         VALUES (?, ?, 1, ?, ?, ?)
         ON CONFLICT(task_type, outcome) DO UPDATE SET
           calls = calls + 1,
           duration_ms = duration_ms + excluded.duration_ms,
           input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens`,
      )
      .run(taskType, outcome, Math.floor(durationMs), inputTokens, outputTokens);
  }

  contextMetrics(): ContextMetric[] {
    return this.db
      .prepare("SELECT key, value FROM context_metrics ORDER BY key")
      .all()
      .map((row) => {
        const record = row as Record<string, unknown>;
        const key = String(record.key);
        const value = Number(record.value);
        if (!Number.isSafeInteger(value) || value < 0) throw new Error(`invalid context metric for "${key}"`);
        return { key: key as ContextMetric["key"], value };
      });
  }

  /** 累加上下文治理计数；字符数等指标可传大于 1 的增量。 */
  recordContextMetric(key: ContextMetric["key"], amount = 1): void {
    if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("context metric amount must be a non-negative integer");
    this.db
      .prepare(
        `INSERT INTO context_metrics (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = value + excluded.value`,
      )
      .run(key, amount);
  }

  /**
   * 读取会话持久化的完整 Pi 会话条目（JSON 字符串）；不存在时返回 undefined。
   * 只返回原始文本，解析与大小校验由调用方负责。
   */
  conversationSessionEntries(conversationId: string): string | undefined {
    const row = this.db.prepare(
      "SELECT entries FROM conversation_sessions WHERE conversation_id=?",
    ).get(conversationId) as { entries: string } | undefined;
    return row?.entries;
  }

  /** 旧库补上会话条目对应的基线 SHA 列。 */
  private migrateConversationSessionHeadSha(): void {
    const columns = this.db.prepare("PRAGMA table_info(conversation_sessions)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "head_sha")) {
      this.db.exec("ALTER TABLE conversation_sessions ADD COLUMN head_sha TEXT");
    }
  }

  /** 旧库补上任务级续跑状态列。 */
  private migrateConversationGoalContinuation(): void {
    const columns = this.db.prepare("PRAGMA table_info(conversation_goals)").all() as Array<{ name: string }>;
    const existing = new Set(columns.map((column) => column.name));
    if (!existing.has("continuation_rounds")) {
      this.db.exec("ALTER TABLE conversation_goals ADD COLUMN continuation_rounds INTEGER NOT NULL DEFAULT 0");
    }
    if (!existing.has("continuation_tokens")) {
      this.db.exec("ALTER TABLE conversation_goals ADD COLUMN continuation_tokens INTEGER NOT NULL DEFAULT 0");
    }
    if (!existing.has("continuation_status")) {
      this.db.exec("ALTER TABLE conversation_goals ADD COLUMN continuation_status TEXT NOT NULL DEFAULT 'active'");
    }
    if (!existing.has("continuation_reason")) {
      this.db.exec("ALTER TABLE conversation_goals ADD COLUMN continuation_reason TEXT NOT NULL DEFAULT ''");
    }
  }

  /** upsert 会话的 Pi 会话条目；记录写入时的基线 SHA，供下次恢复判断陈旧。 */
  saveConversationSessionEntries(conversationId: string, entries: string, headSha?: string): void {
    if (!conversationId || !entries) return;
    this.db.prepare(
      `INSERT INTO conversation_sessions (conversation_id,entries,updated_at,head_sha) VALUES (?,?,?,?)
       ON CONFLICT(conversation_id) DO UPDATE SET
         entries=excluded.entries, updated_at=excluded.updated_at,
         head_sha=COALESCE(excluded.head_sha, conversation_sessions.head_sha)`,
    ).run(conversationId, entries, new Date().toISOString(), headSha ?? null);
  }

  /**
   * 读取会话的 ACP 压缩状态与内容缓存。传入当前模型与窗口做指纹校验：
   * 不一致时视为旧状态并清除，避免换模型/改窗口后沿用错误的 ref 与阈值。
   */
  getAcpState(conversationId: string, model?: string, contextWindow?: number): { state: string; contentStore: string } | undefined {
    const row = this.db.prepare(
      "SELECT state, content_store, model, context_window FROM conversation_acp_state WHERE conversation_id=?",
    ).get(conversationId) as {
      state: string; content_store: string; model: string; context_window: number;
    } | undefined;
    if (!row) return undefined;
    if (
      (model !== undefined && row.model !== model) ||
      (contextWindow !== undefined && row.context_window !== contextWindow)
    ) {
      this.deleteAcpState(conversationId);
      return undefined;
    }
    try {
      JSON.parse(row.state);
      JSON.parse(row.content_store);
    } catch {
      return undefined;
    }
    return { state: row.state, contentStore: row.content_store };
  }

  /** 读取会话最近一次 ACP 状态报告，供上下文面板展示；未启用或状态失效时返回 undefined。 */
  getAcpStatus(conversationId: string): {
    contextUsage: number; activeBlocks: number; totalBlocks: number; tokensCompressed: number; updatedAt: string;
  } | undefined {
    const row = this.db.prepare(
      "SELECT report, updated_at FROM conversation_acp_state WHERE conversation_id=?",
    ).get(conversationId) as { report: string; updated_at: string } | undefined;
    if (!row?.report) return undefined;
    try {
      const parsed = JSON.parse(row.report) as Record<string, unknown>;
      const number = (key: string) => typeof parsed[key] === "number" && Number.isFinite(parsed[key]) ? parsed[key] as number : 0;
      return {
        contextUsage: number("contextUsage"),
        activeBlocks: number("activeBlocks"),
        totalBlocks: number("totalBlocks"),
        tokensCompressed: number("tokensCompressed"),
        updatedAt: row.updated_at,
      };
    } catch {
      return undefined;
    }
  }

  /** 覆盖写入会话的 ACP 压缩状态；传空字符串表示清除该会话状态。 */
  saveAcpState(
    conversationId: string, state: string, contentStore: string,
    model = "", contextWindow = 0, report = "",
  ): void {
    if (!state || !contentStore) {
      this.db.prepare("DELETE FROM conversation_acp_state WHERE conversation_id=?").run(conversationId);
      return;
    }
    this.db.prepare(
      `INSERT INTO conversation_acp_state (conversation_id,state,content_store,model,context_window,report,updated_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(conversation_id) DO UPDATE SET state=excluded.state, content_store=excluded.content_store,
         model=excluded.model, context_window=excluded.context_window, report=excluded.report, updated_at=excluded.updated_at`,
    ).run(conversationId, state, contentStore, model, contextWindow, report, new Date().toISOString());
  }

  /** 删除会话的 ACP 压缩状态。 */
  deleteAcpState(conversationId: string): void {
    this.db.prepare("DELETE FROM conversation_acp_state WHERE conversation_id=?").run(conversationId);
  }

  /** 读取会话条目对应的基线 SHA；没有记录时返回 undefined。 */
  conversationSessionHead(conversationId: string): string | undefined {
    const row = this.db.prepare(
      "SELECT head_sha FROM conversation_sessions WHERE conversation_id=?",
    ).get(conversationId) as { head_sha: string | null } | undefined;
    return row?.head_sha ?? undefined;
  }

  /** 读取会话上次运行时记录的工具目录；兼容早期只存工具名的版本。 */
  conversationToolCatalog(conversationId: string): { fingerprint: string; tools: Array<{ name: string; description: string }> } | undefined {
    const row = this.db.prepare(
      "SELECT tool_fingerprint, tool_names FROM conversation_sessions WHERE conversation_id=?",
    ).get(conversationId) as { tool_fingerprint: string | null; tool_names: string | null } | undefined;
    if (!row?.tool_fingerprint || !row.tool_names) return undefined;
    try {
      const parsed: unknown = JSON.parse(row.tool_names);
      if (!Array.isArray(parsed)) return undefined;
      const tools = parsed.flatMap((item): Array<{ name: string; description: string }> => {
        if (typeof item === "string") return [{ name: item, description: "" }];
        if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
          const entry = item as { name: string; description?: unknown };
          return [{ name: entry.name, description: typeof entry.description === "string" ? entry.description : "" }];
        }
        return [];
      });
      return tools.length > 0 ? { fingerprint: row.tool_fingerprint, tools } : undefined;
    } catch {
      return undefined;
    }
  }

  /** 记录会话本次运行时看到的工具目录（名称 + 描述），供下轮比对。 */
  saveConversationToolCatalog(
    conversationId: string,
    fingerprint: string,
    tools: readonly { name: string; description: string }[],
  ): void {
    this.db.prepare(
      `INSERT INTO conversation_sessions (conversation_id,entries,updated_at,tool_fingerprint,tool_names)
       VALUES (?,?,?,?,?)
       ON CONFLICT(conversation_id) DO UPDATE SET tool_fingerprint=excluded.tool_fingerprint, tool_names=excluded.tool_names`,
    ).run(conversationId, "", new Date().toISOString(), fingerprint, JSON.stringify(tools));
  }

  /** 删除会话的持久化 Pi 会话条目；对话删除时由 ON DELETE CASCADE 兜底。 */
  deleteConversationSessionEntries(conversationId: string): void {
    this.db.prepare("DELETE FROM conversation_sessions WHERE conversation_id=?").run(conversationId);
  }

  /** 保存一次模型请求前的上下文快照；写入前走与轨迹相同的脱敏与限长路径。 */
  saveContextSnapshot(snapshot: ContextSnapshotData): void {
    if (!snapshot.conversationId || !snapshot.turnId) throw new Error("context snapshot requires conversation and turn");
    if (!Number.isSafeInteger(snapshot.requestSeq) || snapshot.requestSeq < 1) throw new Error("invalid context snapshot sequence");
    const breakdown = sanitizeTraceString(JSON.stringify(snapshot.breakdown))!;
    const counts = sanitizeTraceString(JSON.stringify(snapshot.counts))!;
    const items = serializeContextItems(snapshot.items);
    // requestSeq 在每次 Pi session 内从 1 重新计数；落库时改成会话内全局递增，
    // 避免不同轮次出现重复的 #1 并让 /context/:seq 的查询保持唯一。
    const seqRow = this.db.prepare(
      "SELECT COALESCE(MAX(request_seq), 0) + 1 AS seq FROM conversation_context_snapshots WHERE conversation_id=?",
    ).get(snapshot.conversationId) as { seq: number };
    this.db.prepare(
      `INSERT INTO conversation_context_snapshots
         (conversation_id,turn_id,request_seq,created_at,context_window,reserved_output,threshold,estimated_tokens,breakdown,counts,items,truncated)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      snapshot.conversationId, snapshot.turnId, seqRow.seq, snapshot.createdAt,
      snapshot.contextWindow, snapshot.reservedOutput, snapshot.threshold,
      snapshot.estimatedTokens, breakdown, counts, items, snapshot.truncated ? 1 : 0,
    );
    // 限制单会话快照数量：保留最近的记录，压缩边界点也随轮次保留。
    this.db.prepare(
      `DELETE FROM conversation_context_snapshots WHERE conversation_id=? AND id NOT IN
         (SELECT id FROM conversation_context_snapshots WHERE conversation_id=? ORDER BY id DESC LIMIT 300)`,
    ).run(snapshot.conversationId, snapshot.conversationId);
  }

  /** 按请求顺序返回会话的上下文快照（最新在前）。 */
  contextSnapshots(conversationId: string, limit = 300): ContextSnapshotData[] {
    const rows = this.db.prepare(
      "SELECT * FROM conversation_context_snapshots WHERE conversation_id=? ORDER BY request_seq DESC,id DESC LIMIT ?",
    ).all(conversationId, Math.max(1, Math.min(500, limit))) as Record<string, unknown>[];
    return rows.map((row) => this.readContextSnapshot(row));
  }

  contextSnapshot(conversationId: string, requestSeq: number): ContextSnapshotData | undefined {
    const row = this.db.prepare(
      "SELECT * FROM conversation_context_snapshots WHERE conversation_id=? AND request_seq=? ORDER BY id DESC LIMIT 1",
    ).get(conversationId, requestSeq) as Record<string, unknown> | undefined;
    return row ? this.readContextSnapshot(row) : undefined;
  }

  /**
   * 会话的缓存命中统计：缓存 token 记在轮次上， uncached 输入 token 来自 LLM 轨迹。
   * 三者相加即模型实际看到的输入 token，命中率 = cacheRead / (input + cacheRead + cacheWrite)。
   */
  conversationCacheStats(conversationId: string): { inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number } {
    const input = this.db.prepare(
      `SELECT COALESCE(SUM(t.input_tokens), 0) AS total FROM conversation_trace t
       JOIN conversation_turns turn ON turn.id=t.turn_id
       WHERE turn.conversation_id=? AND t.kind='llm' AND t.status='succeeded'
         AND t.sub_agent_run_id IS NULL`,
    ).get(conversationId) as { total: number };
    const cached = this.db.prepare(
      "SELECT COALESCE(SUM(cache_read_tokens), 0) AS read, COALESCE(SUM(cache_write_tokens), 0) AS write FROM conversation_turns WHERE conversation_id=?",
    ).get(conversationId) as { read: number; write: number };
    return {
      inputTokens: Number(input.total),
      cacheReadTokens: Number(cached.read),
      cacheWriteTokens: Number(cached.write),
    };
  }

  private readContextSnapshot(row: Record<string, unknown>): ContextSnapshotData {
    const parseObject = (value: unknown): Record<string, unknown> => {
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
      if (typeof value !== "string") return {};
      try {
        const parsed: unknown = JSON.parse(value);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed as Record<string, unknown> : {};
      } catch {
        return {};
      }
    };
    // items 是数组，不能用「对象」解析器（那会把数组误判成空对象）。
    const parseItems = (value: unknown): ContextSnapshotData["items"] => {
      if (Array.isArray(value)) return value as ContextSnapshotData["items"];
      if (typeof value !== "string") return [];
      try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed) ? parsed as ContextSnapshotData["items"] : [];
      } catch {
        return [];
      }
    };
    return {
      conversationId: String(row.conversation_id),
      turnId: String(row.turn_id ?? ""),
      requestSeq: Number(row.request_seq),
      createdAt: String(row.created_at),
      contextWindow: Number(row.context_window),
      reservedOutput: Number(row.reserved_output),
      threshold: row.threshold === null || row.threshold === undefined ? null : Number(row.threshold),
      estimatedTokens: Number(row.estimated_tokens),
      breakdown: parseObject(row.breakdown) as ContextSnapshotData["breakdown"],
      counts: parseObject(row.counts) as ContextSnapshotData["counts"],
      items: parseItems(row.items),
      truncated: Number(row.truncated) === 1,
    };
  }

  /** 保存子代理会话条目；resume 用它恢复同一委派上下文。 */
  saveSubagentSessionEntries(runId: string, entries: string, headSha?: string): void {
    this.db.prepare(
      `INSERT INTO subagent_sessions (run_id,entries,head_sha,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(run_id) DO UPDATE SET entries=excluded.entries, head_sha=excluded.head_sha, updated_at=excluded.updated_at`,
    ).run(runId, entries, headSha ?? null, new Date().toISOString());
  }

  /** 读取子代理会话条目；不存在时返回 undefined。 */
  getSubagentSessionEntries(runId: string): string | undefined {
    const row = this.db.prepare("SELECT entries FROM subagent_sessions WHERE run_id=?").get(runId) as
      | { entries: string } | undefined;
    return row?.entries;
  }

  /** 已结束但尚未在后续轮次通知的子代理结果。 */
  listUnnotifiedSubagentResults(): Array<{ runId: string; name: string; status: string; result: string }> {
    return (this.db.prepare(
      `SELECT id,name,status,result FROM conversation_subagent_runs
       WHERE notified=0 AND status IN ('completed','failed','cancelled') AND result IS NOT NULL AND result<>''`,
    ).all() as Array<{ id: string; name: string; status: string; result: string }>).map((row) => ({
      runId: row.id, name: row.name, status: row.status, result: row.result,
    }));
  }

  markSubagentNotified(runId: string): void {
    this.db.prepare("UPDATE conversation_subagent_runs SET notified=1 WHERE id=?").run(runId);
  }

  /** 按运行 ID 查询记录；resume 用它校验运行属于同一个会话。 */
  getSubagentRun(runId: string): SubagentRun | undefined {
    const row = this.db.prepare("SELECT * FROM conversation_subagent_runs WHERE id=?").get(runId) as
      | Record<string, unknown> | undefined;
    return row ? this.readSubagentRun(row) : undefined;
  }

  /** 列出管理员自定义的子代理定义。 */
  listSubagentDefinitions(): StoredSubagentDefinition[] {
    return (this.db.prepare(
      "SELECT * FROM subagent_definitions ORDER BY name",
    ).all() as Record<string, unknown>[]).map((row) => {
      let allowedTools: string[] = [];
      try {
        const parsed: unknown = JSON.parse(String(row.allowed_tools));
        if (Array.isArray(parsed)) allowedTools = parsed.filter((item): item is string => typeof item === "string");
      } catch { /* 坏数据按空工具集处理，绝不因此扩权 */ }
      return {
        name: String(row.name),
        description: String(row.description),
        systemPrompt: String(row.system_prompt),
        allowedTools,
        writable: Number(row.writable) === 1,
        updatedAt: String(row.updated_at),
      };
    });
  }

  /** 新增或更新一条自定义定义；工具白名单的合法性由调用方在 HTTP 边界校验。 */
  upsertSubagentDefinition(input: StoredSubagentDefinition): void {
    this.db.prepare(
      `INSERT INTO subagent_definitions (name,description,system_prompt,allowed_tools,writable,updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(name) DO UPDATE SET description=excluded.description,
         system_prompt=excluded.system_prompt, allowed_tools=excluded.allowed_tools,
         writable=excluded.writable, updated_at=excluded.updated_at`,
    ).run(
      input.name, input.description, input.systemPrompt,
      JSON.stringify(input.allowedTools), input.writable ? 1 : 0,
      input.updatedAt ?? new Date().toISOString(),
    );
  }

  deleteSubagentDefinition(name: string): boolean {
    return this.db.prepare("DELETE FROM subagent_definitions WHERE name=?").run(name).changes > 0;
  }

  /** 新建一次子代理运行记录；同一 runId 重复写入时忽略，避免 SSE 重连重复落库。 */
  startSubagentRun(run: SubagentRun): void {
    this.db.prepare(
      `INSERT OR IGNORE INTO conversation_subagent_runs
       (id,conversation_id,turn_id,name,status,task,result,error,steps,started_at,finished_at,duration_ms)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      run.id, run.conversationId, run.turnId, run.name, run.status, run.task,
      run.result ?? null, run.error ?? null, JSON.stringify(run.steps),
      run.startedAt, run.finishedAt ?? null, run.durationMs ?? null,
    );
  }

  /** 更新子代理运行快照；只覆盖传入字段，步骤数组整体替换。 */
  updateSubagentRun(runId: string, patch: Partial<Pick<SubagentRun,
    "status" | "result" | "error" | "steps" | "finishedAt" | "durationMs">>): void {
    const assignments: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [column, value] of Object.entries({
      status: patch.status,
      result: patch.result,
      error: patch.error,
      steps: patch.steps === undefined ? undefined : JSON.stringify(patch.steps),
      finished_at: patch.finishedAt,
      duration_ms: patch.durationMs,
    })) {
      if (value === undefined) continue;
      assignments.push(`${column}=?`);
      values.push(value as string | number | null);
    }
    if (assignments.length === 0) return;
    values.push(runId);
    this.db.prepare(
      `UPDATE conversation_subagent_runs SET ${assignments.join(",")} WHERE id=?`,
    ).run(...values);
  }

  /** 按会话列出子代理运行记录（最新在前），供对话详情恢复卡片。 */
  listSubagentRuns(conversationId: string, limit = 200): SubagentRun[] {
    const rows = this.db.prepare(
      `SELECT * FROM conversation_subagent_runs WHERE conversation_id=?
       ORDER BY started_at DESC,id DESC LIMIT ?`,
    ).all(conversationId, Math.max(1, Math.min(500, limit))) as Record<string, unknown>[];
    return rows.map((row) => this.readSubagentRun(row));
  }

  private readSubagentRun(row: Record<string, unknown>): SubagentRun {
    let steps: SubagentRun["steps"] = [];
    if (typeof row.steps === "string") {
      try {
        const parsed: unknown = JSON.parse(row.steps);
        if (Array.isArray(parsed)) steps = parsed as SubagentRun["steps"];
      } catch { /* 坏数据按空轨迹处理，不让整条记录丢失 */ }
    }
    return {
      id: String(row.id),
      conversationId: String(row.conversation_id),
      turnId: String(row.turn_id),
      name: String(row.name),
      status: row.status as SubagentRun["status"],
      task: String(row.task),
      ...(row.result !== null && row.result !== undefined ? { result: String(row.result) } : {}),
      ...(row.error !== null && row.error !== undefined ? { error: String(row.error) } : {}),
      steps,
      startedAt: String(row.started_at),
      ...(row.finished_at !== null && row.finished_at !== undefined ? { finishedAt: String(row.finished_at) } : {}),
      ...(row.duration_ms !== null && row.duration_ms !== undefined ? { durationMs: Number(row.duration_ms) } : {}),
    };
  }

  startTrace(
    scope: TraceScope,
    attempt: number,
    kind: TraceKind,
    name: string,
    model = "",
    rawContent: string | null = null,
    details: { round?: number; input?: string | null; schema?: string | null } = {},
  ): number {
    const turnId = traceScopeId(scope);
    if (!Number.isSafeInteger(attempt) || attempt <= 0) {
      throw new Error("trace requires a positive attempt number");
    }
    if (kind !== "tool" && kind !== "llm" && kind !== "context") throw new Error(`unsupported trace kind "${kind}"`);
    if (
      !name.trim() ||
      name.length > 128 ||
      model.length > 256 ||
      (details.round !== undefined && (!Number.isSafeInteger(details.round) || details.round <= 0))
    ) {
      throw new Error("trace name or model is invalid");
    }
    const result = this.db
      .prepare(
        `INSERT INTO conversation_trace
         (turn_id,attempt,round,kind,name,status,started_at,model,trace_input,trace_schema,raw_content,sub_agent_run_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        turnId,
        attempt,
        details.round ?? null,
        kind,
        scope.subAgentRunId ? `subagent:${name}` : name,
        "running",
        new Date().toISOString(),
        model || null,
        sanitizeTraceString(details.input ?? null),
        sanitizeTraceString(details.schema ?? null),
        sanitizeTraceString(rawContent),
        scope.subAgentRunId ?? null,
      );
    const id = Number(result.lastInsertRowid);
    if (!Number.isSafeInteger(id)) throw new Error("SQLite returned an invalid trace ID");
    return id;
  }

  finishTrace(
    traceId: number,
    status: Exclude<TraceStatus, "running">,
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
    if (
      !Number.isSafeInteger(traceId) ||
      traceId <= 0 ||
      (status !== "succeeded" && status !== "failed") ||
      !Number.isFinite(durationMs) ||
      durationMs < 0 ||
      (inputTokens !== undefined && (!Number.isSafeInteger(inputTokens) || inputTokens < 0)) ||
      (outputTokens !== undefined && (!Number.isSafeInteger(outputTokens) || outputTokens < 0)) ||
      (requestStartedAt !== undefined && !Number.isFinite(Date.parse(requestStartedAt))) ||
      (responseHeadersMs !== undefined && (!Number.isFinite(responseHeadersMs) || responseHeadersMs < 0)) ||
      (firstTokenMs !== undefined && (!Number.isFinite(firstTokenMs) || firstTokenMs < 0)) ||
      (generationDurationMs !== undefined && (!Number.isFinite(generationDurationMs) || generationDurationMs < 0))
    ) {
      throw new Error("event trace completion is invalid");
    }
    const result = this.db
      .prepare(
        `UPDATE conversation_trace SET status=?, finished_at=?, duration_ms=?, input_tokens=?, output_tokens=?, error_detail=?,
         trace_output=?, first_token_ms=?, generation_duration_ms=?, request_started_at=?, response_headers_ms=?
         WHERE id=? AND status='running'`,
      )
      .run(
        status,
        new Date().toISOString(),
        Math.floor(durationMs),
        inputTokens ?? null,
        outputTokens ?? null,
        sanitizeTraceString(errorDetail ?? null),
        sanitizeTraceString(output ?? null),
        firstTokenMs === undefined ? null : Math.floor(firstTokenMs),
        generationDurationMs === undefined ? null : Math.floor(generationDurationMs),
        requestStartedAt ?? null,
        responseHeadersMs === undefined ? null : Math.floor(responseHeadersMs),
        traceId,
      );
    if (result.changes !== 1) throw new Error(`event trace "${traceId}" is not running`);
  }
  startExecutionStep(input: {
    turnId: string;
    attempt: number;
    step: string;
    input?: unknown;
  }): number {
    const { turnId, attempt } = input;
    if (
      !turnId.trim() || turnId.length > 256 ||
      !/^[a-z][a-z0-9_.-]{1,127}$/.test(input.step) ||
      !Number.isSafeInteger(attempt) || attempt <= 0
    ) {
      throw new Error("execution step identity or step is invalid");
    }
    const result = this.db
      .prepare(
        `INSERT INTO execution_steps (turn_id,attempt,step,status,started_at,input_json)
         VALUES (?,?,?,?,?,?)`,
      )
      .run(
        turnId,
        attempt,
        input.step,
        "running",
        new Date().toISOString(),
        serializeTraceValue(input.input),
      );
    const id = Number(result.lastInsertRowid);
    if (!Number.isSafeInteger(id)) throw new Error("SQLite returned an invalid execution step ID");
    return id;
  }

  finishExecutionStep(
    id: number,
    status: Exclude<ExecutionStepStatus, "running">,
    durationMs: number,
    output?: unknown,
    errorDetail?: string,
  ): void {
    if (
      !Number.isSafeInteger(id) || id <= 0 ||
      !["succeeded", "failed", "ignored", "unknown", "interrupted"].includes(status) ||
      !Number.isFinite(durationMs) || durationMs < 0
    ) {
      throw new Error("execution event completion is invalid");
    }
    const result = this.db
      .prepare(
        `UPDATE execution_steps SET status=?,finished_at=?,duration_ms=?,output_json=?,error_detail=?
         WHERE id=? AND status='running'`,
      )
      .run(
        status,
        new Date().toISOString(),
        Math.floor(durationMs),
        serializeTraceValue(output),
        errorDetail ? redactSensitiveText(errorDetail).slice(0, 8192) : null,
        id,
      );
    if (result.changes !== 1) throw new Error(`execution event "${id}" is not running`);
  }

  recordExecutionStep(input: {
    turnId: string;
    attempt: number;
    step: string;
    status: Exclude<ExecutionStepStatus, "running">;
    input?: unknown;
    output?: unknown;
    errorDetail?: string;
  }): number {
    const id = this.startExecutionStep(input);
    this.finishExecutionStep(id, input.status, 0, input.output, input.errorDetail);
    return id;
  }

  /**
   * 按保留策略裁剪历史，并返回被删掉的会话摘要。
   * 调用方据此逐个触发会话删除 hook，让插件与 Git 资源也能针对具体会话清理，
   * 而不是只靠事后的全局孤儿 ref sweep。
   */
  pruneHistory(historyBefore: Date, auditBefore: Date): PrunedConversation[] {
    if (Number.isNaN(historyBefore.valueOf()) || Number.isNaN(auditBefore.valueOf())) {
      throw new Error("history and audit retention cutoffs are required");
    }
    return this.transaction(() => {
      const history = historyBefore.toISOString();
      const audit = auditBefore.toISOString();
      // 保留仍有排队或运行中轮次的对话；先记下要删的会话及其轮次，再显式清理各表。
      const targets = (
        this.db
          .prepare(
            `SELECT c.id AS conversationId, c.project_id AS projectId,
                    COALESCE(GROUP_CONCAT(t.id), '') AS turnIds
             FROM conversations c
             LEFT JOIN conversation_turns t ON t.conversation_id = c.id
             WHERE c.updated_at < ?
               AND c.id NOT IN (
                 SELECT conversation_id FROM conversation_turns WHERE status IN ('queued','running')
               )
             GROUP BY c.id`,
          )
          .all(history) as { conversationId: string; projectId: number; turnIds: string }[]
      ).map((row) => ({
        conversationId: row.conversationId,
        projectId: row.projectId,
        turnIds: row.turnIds ? row.turnIds.split(",") : [],
      }));
      if (targets.length > 0) {
        const placeholders = targets.map(() => "?").join(",");
        const ids = targets.map((target) => target.conversationId);
        this.db
          .prepare(
            `DELETE FROM conversation_trace WHERE turn_id IN
             (SELECT id FROM conversation_turns WHERE conversation_id IN (${placeholders}))`,
          )
          .run(...ids);
        this.db
          .prepare(
            `DELETE FROM execution_steps WHERE turn_id IN
             (SELECT id FROM conversation_turns WHERE conversation_id IN (${placeholders}))`,
          )
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_context_snapshots WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_sessions WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_plans WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_goals WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_push_compensations WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_acp_state WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_followups WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_uploads WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_feedback WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_messages WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db
          .prepare(`DELETE FROM conversation_turns WHERE conversation_id IN (${placeholders})`)
          .run(...ids);
        this.db.prepare(`DELETE FROM conversations WHERE id IN (${placeholders})`).run(...ids);
      }
      this.db
        .prepare("DELETE FROM model_token_usage WHERE day < ?")
        .run(historyBefore.toISOString().slice(0, 10));
      this.db.prepare("DELETE FROM audit_events WHERE created_at < ?").run(audit);
      return targets;
    });
  }

  reserveModelTokens(dailyLimit: number, tokens: number): string {
    if (dailyLimit <= 0 || tokens <= 0) {
      throw new Error("daily model token limit and reservation must be positive");
    }
    const day = new Date().toISOString().slice(0, 10);
    this.transaction(() => {
      this.db.prepare("INSERT INTO model_token_usage(day) VALUES (?) ON CONFLICT(day) DO NOTHING").run(day);
      const result = this.db
        .prepare(
          `UPDATE model_token_usage SET reserved_tokens = reserved_tokens + ?
           WHERE day = ? AND used_tokens + reserved_tokens + ? <= ?`,
        )
        .run(tokens, day, tokens, dailyLimit);
      if (result.changes !== 1) {
        throw new ModelBudgetExceededError(dailyLimit);
      }
    });
    return day;
  }

  /** 读取当日已用 + 预留的 token 与费用，供 UI 展示预算余量。 */
  getDailyUsage(): { tokens: number; costUsd: number } {
    const day = new Date().toISOString().slice(0, 10);
    const tokenRow = this.db.prepare(
      "SELECT used_tokens,reserved_tokens FROM model_token_usage WHERE day=?",
    ).get(day) as { used_tokens: number; reserved_tokens: number } | undefined;
    const costRow = this.db.prepare(
      "SELECT used_usd,reserved_usd FROM model_cost_usage WHERE day=?",
    ).get(day) as { used_usd: number; reserved_usd: number } | undefined;
    return {
      tokens: Number(tokenRow?.used_tokens ?? 0) + Number(tokenRow?.reserved_tokens ?? 0),
      costUsd: Number(costRow?.used_usd ?? 0) + Number(costRow?.reserved_usd ?? 0),
    };
  }

  /** 预留当日模型费用；超额抛统一预算错误，按 UTC 日归集。 */
  reserveModelCost(limitUsd: number, costUsd: number): string {
    if (limitUsd <= 0 || costUsd <= 0) {
      throw new Error("model cost limit and reservation must be positive");
    }
    const day = new Date().toISOString().slice(0, 10);
    this.transaction(() => {
      this.db.prepare("INSERT INTO model_cost_usage(day) VALUES (?) ON CONFLICT(day) DO NOTHING").run(day);
      const result = this.db.prepare(
        `UPDATE model_cost_usage SET reserved_usd = reserved_usd + ?
         WHERE day = ? AND used_usd + reserved_usd + ? <= ?`,
      ).run(costUsd, day, costUsd, limitUsd);
      if (result.changes !== 1) throw new ModelBudgetExceededError(limitUsd);
    });
    return day;
  }

  /** 结算费用预留；失败时按预留量计入，避免漏算。 */
  settleModelCost(day: string, reserved: number, actual: number): void {
    if (!day || reserved <= 0 || actual < 0) return;
    const settled = Math.min(actual, reserved);
    this.transaction(() => {
      this.db.prepare(
        "UPDATE model_cost_usage SET used_usd = used_usd + ?, reserved_usd = MAX(0, reserved_usd - ?) WHERE day=?",
      ).run(settled, reserved, day);
    });
  }

  settleModelTokens(day: string, reserved: number, actual: number): void {
    if (!day || reserved <= 0 || actual < 0) throw new Error("model token reservation settlement is invalid");
    const result = this.db
      .prepare(
        `UPDATE model_token_usage
         SET reserved_tokens = reserved_tokens - ?, used_tokens = used_tokens + ?
         WHERE day = ? AND reserved_tokens >= ?`,
      )
      .run(reserved, actual, day, reserved);
    if (result.changes !== 1) throw new Error("model token reservation no longer exists");
  }

  async backup(destination: string): Promise<void> {
    if (!destination.trim()) throw new Error("backup destination is required");
    const output = resolve(destination);
    if (this.path !== ":memory:" && output === resolve(this.path)) {
      throw new Error("backup destination must differ from the database path");
    }
    try {
      await import("node:fs/promises").then(({ lstat }) => lstat(output));
      throw new Error(`backup destination "${output}" already exists`);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        // 仅当目标不存在时创建备份，避免覆盖已有文件。
      } else {
        throw error;
      }
    }
    await mkdir(dirname(output), { recursive: true });
    await sqliteBackup(this.db, output);
  }

  createConversation(input: CreateConversationInput): CreatedConversationTurn {
    this.validateConversationInput(input);
    const conversationId = input.id ?? randomUUID();
    const mode = input.mode ?? defaultConversationMode;
    const now = new Date().toISOString();
    return this.transaction(() => {
      this.db.prepare(
        `INSERT INTO conversations
         (id,project_id,project_name,target_branch,mode,base_sha,base_branch,owner_user_id,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        conversationId, input.projectId, input.projectName, input.targetBranch, mode,
        input.baseSha ?? input.headSha, input.targetBranch, input.ownerUserId ?? "", now, now,
      );
      return this.enqueueConversationTurn(conversationId, input, now);
    });
  }

  /**
   * 把会话记录截断到某一轮结束时的状态：删除其后的轮次、消息、轨迹、
   * 排队消息、上下文快照与附件记录。Pi 会话条目同步清空，后续轮次使用
   * Corvex 自己保存的有界历史证据，避免模型看到未来的消息。
   */
  async restoreConversationToTurn(
    conversationId: string,
    turnId: string,
  ): Promise<{ removedTurns: number; removedMessages: number; removedUploads: number }> {
    const removed = this.transaction(() => {
      const target = this.db.prepare(
        "SELECT id,created_at,message_id FROM conversation_turns WHERE id=? AND conversation_id=? AND role='assistant'",
      ).get(turnId, conversationId) as { id: string; created_at: string; message_id: string | null } | undefined;
      if (!target) throw new Error("conversation turn not found");
      // 同一毫秒内创建的轮次很多，必须按插入顺序而不是时间戳判断「之后」。
      const laterIds = (this.db.prepare(
        `SELECT id FROM conversation_turns
         WHERE conversation_id=? AND rowid>(SELECT rowid FROM conversation_turns WHERE id=?)`,
      ).all(conversationId, target.id) as { id: string }[]).map((turn) => turn.id);
      const list = (values: string[]) => values.map(() => "?").join(",");

      const removedMessages = target.message_id
        ? this.db.prepare(
            `SELECT id,upload_snapshot FROM conversation_messages
             WHERE conversation_id=? AND rowid>(SELECT rowid FROM conversation_messages WHERE id=?)`,
          ).all(conversationId, target.message_id) as Array<{ id: string; upload_snapshot: string }>
        : this.db.prepare(
            `SELECT id,upload_snapshot FROM conversation_messages WHERE conversation_id=? AND created_at>?`,
          ).all(conversationId, target.created_at) as Array<{ id: string; upload_snapshot: string }>;
      const removedMessageIds = removedMessages.map((message) => message.id);
      const uploadIds = new Set<string>();
      for (const id of laterIds) {
        const row = this.db.prepare("SELECT upload_ids FROM conversation_turns WHERE id=?").get(id) as
          | { upload_ids: string }
          | undefined;
        for (const uploadId of parseStoredIds(row?.upload_ids)) uploadIds.add(uploadId);
      }
      for (const message of removedMessages) {
        for (const uploadId of parseStoredIds(message.upload_snapshot)) uploadIds.add(uploadId);
      }
      const uploadRows = uploadIds.size
        ? this.db.prepare(
            `SELECT id,storage_path FROM conversation_uploads WHERE id IN (${list([...uploadIds])})`,
          ).all(...uploadIds) as Array<{ id: string; storage_path: string }>
        : [];

      if (laterIds.length) {
        const placeholders = list(laterIds);
        this.db.prepare(`DELETE FROM conversation_trace WHERE turn_id IN (${placeholders})`).run(...laterIds);
        this.db.prepare(`DELETE FROM execution_steps WHERE turn_id IN (${placeholders})`).run(...laterIds);
        this.db.prepare(`DELETE FROM conversation_context_snapshots WHERE turn_id IN (${placeholders})`).run(...laterIds);
      }
      if (removedMessageIds.length) {
        this.db.prepare(`DELETE FROM conversation_messages WHERE id IN (${list(removedMessageIds)})`)
          .run(...removedMessageIds);
      }
      if (uploadIds.size) {
        this.db.prepare(`DELETE FROM conversation_uploads WHERE id IN (${list([...uploadIds])})`).run(...uploadIds);
      }
      // 排队消息都是等待执行的新任务，还原到过去时全部丢弃。
      this.db.prepare("DELETE FROM conversation_followups WHERE conversation_id=?").run(conversationId);
      if (laterIds.length) {
        this.db.prepare(`DELETE FROM conversation_turns WHERE id IN (${list(laterIds)})`).run(...laterIds);
      }
      this.db.prepare("UPDATE conversation_sessions SET entries='[]',updated_at=? WHERE conversation_id=?")
        .run(new Date().toISOString(), conversationId);
      if (removedMessageIds.length) {
        this.db.prepare(
          `UPDATE conversations SET summary='',summary_message_id='',updated_at=?
           WHERE id=? AND summary_message_id IN (${list(removedMessageIds)})`,
        ).run(new Date().toISOString(), conversationId, ...removedMessageIds);
      }
      return {
        paths: uploadRows.map((row) => row.storage_path),
        removedTurns: laterIds.length,
        removedMessages: removedMessageIds.length,
        removedUploads: uploadRows.length,
      };
    });

    for (const path of removed.paths) await rm(resolve(path), { force: true }).catch(() => undefined);
    return {
      removedTurns: removed.removedTurns,
      removedMessages: removed.removedMessages,
      removedUploads: removed.removedUploads,
    };
  }

  /**
   * 从另一会话复制截至某一轮的历史到新会话：轮次、消息、轨迹、执行步骤、
   * 上下文快照、附件与完整 Pi 会话条目。新会话拥有独立 ID 与独立的附件文件。
   */
  async forkConversationState(
    sourceId: string,
    targetId: string,
    untilTurnId: string,
    storageRoot: string,
  ): Promise<{ copiedTurns: number; copiedUploads: number }> {
    const copies = this.transaction(() => {
      const source = this.db.prepare("SELECT title,summary,summary_message_id FROM conversations WHERE id=?")
        .get(sourceId) as { title: string; summary: string; summary_message_id: string } | undefined;
      const target = this.db.prepare("SELECT id FROM conversations WHERE id=?").get(targetId);
      if (!source || !target) throw new Error("fork source or target conversation not found");
      const cutoff = this.db.prepare(
        "SELECT rowid,message_id FROM conversation_turns WHERE id=? AND conversation_id=?",
      ).get(untilTurnId, sourceId) as { rowid: number; message_id: string | null } | undefined;
      if (!cutoff) throw new Error("conversation turn not found");

      const turnMap = new Map<string, string>();
      const messageMap = new Map<string, string>();
      const uploadMap = new Map<string, string>();
      const fileCopies: Array<{ from: string; to: string }> = [];
      const insert = (table: string, row: Record<string, unknown>, overrides: Record<string, unknown>) => {
        const columns = Object.keys(row).filter(
          (column) => table === "conversation_trace" || table === "execution_steps" || table === "conversation_context_snapshots"
            ? column !== "id"
            : true,
        );
        const values = columns.map((column) => overrides[column] ?? row[column]);
        this.db.prepare(
          `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
        ).run(...(values as never[]));
      };

      const sourceTurns = this.db.prepare(
        "SELECT * FROM conversation_turns WHERE conversation_id=? AND rowid<=? ORDER BY rowid",
      ).all(sourceId, cutoff.rowid) as Record<string, unknown>[];
      for (const row of sourceTurns) {
        const newId = randomUUID();
        turnMap.set(String(row.id), newId);
        insert("conversation_turns", row, { id: newId, conversation_id: targetId });
      }

      // 必须按 rowid 读取：同一轮的用户/助手消息时间戳相同，按索引顺序读会把助手消息排在用户前面。
      const sourceMessages = cutoff.message_id
        ? this.db.prepare(
            "SELECT * FROM conversation_messages WHERE conversation_id=? AND rowid<=(SELECT rowid FROM conversation_messages WHERE id=?) ORDER BY rowid",
          ).all(sourceId, cutoff.message_id) as Record<string, unknown>[]
        : this.db.prepare(
            "SELECT * FROM conversation_messages WHERE conversation_id=? AND created_at<=(SELECT created_at FROM conversation_turns WHERE id=?) ORDER BY rowid",
          ).all(sourceId, untilTurnId) as Record<string, unknown>[];
      for (const row of sourceMessages) {
        const newId = randomUUID();
        messageMap.set(String(row.id), newId);
        insert("conversation_messages", row, {
          id: newId,
          conversation_id: targetId,
          ...(row.turn_id && turnMap.has(String(row.turn_id)) ? { turn_id: turnMap.get(String(row.turn_id)) } : {}),
        });
      }
      for (const [oldId, newId] of turnMap) {
        const original = sourceTurns.find((row) => row.id === oldId)!;
        const messageId = messageMap.get(String(original.message_id ?? ""));
        const userMessageId = messageMap.get(String(original.user_message_id ?? ""));
        if (!messageId && !userMessageId) continue;
        this.db.prepare("UPDATE conversation_turns SET message_id=?,user_message_id=? WHERE id=?")
          .run(messageId ?? null, userMessageId ?? null, newId);
      }

      for (const table of ["conversation_trace", "execution_steps", "conversation_context_snapshots"] as const) {
        const rows = this.db.prepare(
          `SELECT * FROM ${table} WHERE turn_id IN (${[...turnMap.keys()].map(() => "?").join(",") || "NULL"})`,
        ).all(...turnMap.keys()) as Record<string, unknown>[];
        for (const row of rows) {
          insert(table, row, {
            ...(table === "conversation_context_snapshots" ? { conversation_id: targetId } : {}),
            ...(row.turn_id && turnMap.has(String(row.turn_id)) ? { turn_id: turnMap.get(String(row.turn_id)) } : {}),
          });
        }
      }

      const uploadIds = new Set<string>();
      for (const row of sourceTurns) for (const id of parseStoredIds(row.upload_ids as string | undefined)) uploadIds.add(id);
      for (const row of sourceMessages) {
        for (const item of parseStoredIds(row.upload_snapshot as string | undefined)) uploadIds.add(item);
      }
      if (uploadIds.size) {
        const uploads = this.db.prepare(
          `SELECT * FROM conversation_uploads WHERE id IN (${[...uploadIds].map(() => "?").join(",")})`,
        ).all(...uploadIds) as Record<string, unknown>[];
        for (const row of uploads) {
          const newId = randomUUID();
          uploadMap.set(String(row.id), newId);
          const oldPath = String(row.storage_path);
          const newPath = oldPath.replace(`/${sourceId}/`, `/${targetId}/`);
          insert("conversation_uploads", row, {
            id: newId, conversation_id: targetId, storage_path: newPath,
          });
          fileCopies.push({ from: resolve(storageRoot, oldPath), to: resolve(storageRoot, newPath) });
        }
      }
      const remapIds = (value: string | undefined) => JSON.stringify(
        parseStoredIds(value).map((id) => uploadMap.get(id) ?? id),
      );
      for (const [oldId, newId] of turnMap) {
        const original = sourceTurns.find((row) => row.id === oldId)!;
        this.db.prepare("UPDATE conversation_turns SET upload_ids=? WHERE id=?")
          .run(remapIds(original.upload_ids as string | undefined), newId);
      }
      for (const [oldId, newId] of messageMap) {
        const original = sourceMessages.find((row) => row.id === oldId)!;
        this.db.prepare("UPDATE conversation_messages SET upload_snapshot=? WHERE id=?")
          .run(remapIds(original.upload_snapshot as string | undefined), newId);
      }

      const session = this.db.prepare("SELECT entries FROM conversation_sessions WHERE conversation_id=?")
        .get(sourceId) as { entries: string } | undefined;
      if (session) this.saveConversationSessionEntries(targetId, session.entries);
      // 压缩状态里的 ref 绑定源会话消息，派生会话必须从历史重建，不能直接复制。
      this.db.prepare("DELETE FROM conversation_acp_state WHERE conversation_id=?").run(targetId);
      this.db.prepare("UPDATE conversations SET title=?,summary=?,summary_message_id=? WHERE id=?")
        .run(source.title, source.summary, source.summary_message_id, targetId);

      return { fileCopies, copiedTurns: turnMap.size, copiedUploads: uploadMap.size };
    });

    for (const file of copies.fileCopies) {
      await mkdir(dirname(file.to), { recursive: true });
      await copyFile(file.from, file.to).catch(() => undefined);
    }
    return { copiedTurns: copies.copiedTurns, copiedUploads: copies.copiedUploads };
  }

  /** 全部会话 ID，用于清理镜像里已无对应会话的改动 ref。 */
  listConversationIds(): string[] {
    return (this.db.prepare("SELECT id FROM conversations").all() as { id: string }[]).map((row) => row.id);
  }

  listConversations(limit = 50, offset = 0, archived = false, ownerUserId = ""): ConversationPage {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("conversation list limit must be between 1 and 100");
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) {
      throw new Error("conversation list offset must be between 0 and 1000000");
    }
    const count = this.db.prepare("SELECT COUNT(*) AS count FROM conversations WHERE archived=? AND owner_user_id=?").get(archived ? 1 : 0, ownerUserId) as Record<string, unknown>;
    const rows = this.db.prepare(
      `SELECT conversations.*,
         (SELECT COUNT(*) FROM conversation_turns
          WHERE conversation_id=conversations.id AND role='assistant') AS turn_count,
         (SELECT status FROM conversation_turns
          WHERE conversation_id=conversations.id AND role='assistant'
          ORDER BY created_at DESC,rowid DESC LIMIT 1) AS last_turn_status
       FROM conversations WHERE archived=? AND owner_user_id=? ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?`,
    ).all(archived ? 1 : 0, ownerUserId, limit, offset);
    return { items: rows.map((row) => this.readConversationSummary(row as Record<string, unknown>)), total: numberColumn(count, "count") };
  }

  /** 供灰度对比工具列出会话：不按 owner 过滤，按轮次数倒序取长会话。 */
  listConversationsForAnalysis(limit = 20, minTurns = 1): Array<{ id: string; title: string; turnCount: number; updatedAt: string }> {
    const rows = this.db.prepare(
      `SELECT id, title, updated_at, turn_count FROM (
         SELECT conversations.id, conversations.title, conversations.updated_at,
           (SELECT COUNT(*) FROM conversation_turns
            WHERE conversation_id=conversations.id AND role='assistant') AS turn_count
         FROM conversations
       ) WHERE turn_count >= ? ORDER BY turn_count DESC, updated_at DESC LIMIT ?`,
    ).all(minTurns, limit) as { id: string; title: string; updated_at: string; turn_count: number }[];
    return rows.map((row) => ({
      id: row.id, title: row.title, turnCount: row.turn_count, updatedAt: row.updated_at,
    }));
  }

  getConversation(conversationId: string): Conversation | undefined {
    const row = this.db.prepare(
      `SELECT conversations.*,
         (SELECT COUNT(*) FROM conversation_turns
          WHERE conversation_id=conversations.id AND role='assistant') AS turn_count,
         (SELECT status FROM conversation_turns
          WHERE conversation_id=conversations.id AND role='assistant'
          ORDER BY created_at DESC,rowid DESC LIMIT 1) AS last_turn_status
       FROM conversations WHERE id=?`,
    ).get(conversationId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    // 每条助手回复对应一轮 conversation_turns；把轮次状态、轨迹与执行步骤数量一并带出，
    // 让对话页无需额外请求就能提示「本轮有轨迹/记录可查看」。
    const messages = this.db.prepare(
      `SELECT conversation_messages.*, conversation_turns.status AS turn_status,
         conversation_turns.process AS turn_process, conversation_turns.model AS turn_model,
         conversation_turns.created_at AS turn_created_at, conversation_turns.updated_at AS turn_updated_at,
         (SELECT COALESCE(SUM(COALESCE(output_tokens, 0)), 0) FROM conversation_trace
          WHERE turn_id=conversation_messages.turn_id AND kind='llm' AND status='succeeded') AS generation_output_tokens,
         (SELECT COALESCE(SUM(COALESCE(generation_duration_ms, 0)), 0) FROM conversation_trace
          WHERE turn_id=conversation_messages.turn_id AND kind='llm' AND status='succeeded') AS generation_duration_ms,
         (SELECT COALESCE(SUM(COALESCE(input_tokens, 0)), 0) FROM conversation_trace
          WHERE turn_id=conversation_messages.turn_id AND kind='llm' AND status='succeeded') AS generation_input_tokens,
         conversation_turns.cache_read_tokens AS turn_cache_read_tokens,
         conversation_turns.cache_write_tokens AS turn_cache_write_tokens,
         (SELECT COUNT(*) FROM conversation_trace WHERE turn_id=conversation_messages.turn_id) AS trace_count,
         (SELECT COUNT(*) FROM execution_steps WHERE turn_id=conversation_messages.turn_id) AS step_count
       FROM conversation_messages
       LEFT JOIN conversation_turns ON conversation_turns.id=conversation_messages.turn_id
       WHERE conversation_messages.conversation_id=? ORDER BY conversation_messages.created_at,conversation_messages.rowid`,
    ).all(conversationId).map((value) => this.readConversationMessage(value as Record<string, unknown>));
    // 工具调用摘要按轮次归组，只读取列表展示所需的字段，避免把整条轨迹带进列表接口。
    const toolCallsByTurn = new Map<string, ConversationToolCall[]>();
    const turnIds = messages.flatMap((message) => (message.role === "assistant" && message.turnId ? [message.turnId] : []));
    if (turnIds.length > 0) {
      const rows = this.db.prepare(
        `SELECT turn_id, name, status, trace_input, trace_output, duration_ms FROM conversation_trace
         WHERE kind='tool' AND turn_id IN (${turnIds.map(() => "?").join(",")})
         ORDER BY started_at,id`,
      ).all(...turnIds);
      for (const value of rows) {
        const toolRow = value as Record<string, unknown>;
        const turnId = stringColumn(toolRow, "turn_id");
        const calls = toolCallsByTurn.get(turnId) ?? [];
        if (calls.length >= maxConversationToolCalls) continue;
        calls.push(this.readConversationToolCall(toolRow));
        toolCallsByTurn.set(turnId, calls);
      }
    }
    return {
      ...this.readConversationSummary(row),
      messages: messages.map((message) => ({
        ...message,
        toolCalls: message.turnId ? toolCallsByTurn.get(message.turnId) ?? [] : [],
      })),
    };
  }

  /** 记录一条会话反馈；会话与轮次必须已存在，由路由层校验归属。 */
  createConversationFeedback(input: {
    conversationId: string;
    turnId: string;
    userId: string;
    username: string;
    content: string;
  }): ConversationFeedback {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO conversation_feedback
       (id,conversation_id,turn_id,user_id,username,content,status,note,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id, input.conversationId, input.turnId, input.userId, input.username,
      input.content, "pending", "", now, now,
    );
    return this.getConversationFeedback(id)!;
  }

  getConversationFeedback(id: string): ConversationFeedback | undefined {
    const row = this.db.prepare("SELECT * FROM conversation_feedback WHERE id=?").get(id) as Record<string, unknown> | undefined;
    return row ? this.readConversationFeedbackRow(row) : undefined;
  }

  /** 管理员分页列出反馈，最新在前；可按状态过滤。 */
  listConversationFeedback(
    limit: number,
    offset: number,
    status?: ConversationFeedbackFilter,
  ): { items: ConversationFeedback[]; total: number } {
    const where = status === "unresolved"
      ? " WHERE status IN ('pending','in_progress')"
      : status ? " WHERE status=?" : "";
    const args = status && status !== "unresolved" ? [status] : [];
    const total = numberColumn(
      this.db.prepare(`SELECT COUNT(*) AS count FROM conversation_feedback${where}`).get(...args) as Record<string, unknown>,
      "count",
    );
    const items = (this.db.prepare(
      `SELECT * FROM conversation_feedback${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
    ).all(...args, limit, offset) as Record<string, unknown>[]).map((row) => this.readConversationFeedbackRow(row));
    return { items, total };
  }

  /** 更新处理状态与备注；至少带一个字段。 */
  updateConversationFeedback(
    id: string,
    patch: { status?: ConversationFeedbackStatus; note?: string },
  ): ConversationFeedback | undefined {
    const sets: string[] = [];
    const values: Array<string> = [];
    if (patch.status !== undefined) {
      sets.push("status=?");
      values.push(patch.status);
    }
    if (patch.note !== undefined) {
      sets.push("note=?");
      values.push(patch.note);
    }
    if (sets.length === 0) return this.getConversationFeedback(id);
    sets.push("updated_at=?");
    values.push(new Date().toISOString(), id);
    const changes = this.db.prepare(
      `UPDATE conversation_feedback SET ${sets.join(",")} WHERE id=?`,
    ).run(...values).changes;
    return changes === 1 ? this.getConversationFeedback(id) : undefined;
  }

  private readConversationFeedbackRow(row: Record<string, unknown>): ConversationFeedback {
    const rawStatus = stringColumn(row, "status");
    const status: ConversationFeedbackStatus = rawStatus === "in_progress" || rawStatus === "resolved"
      ? rawStatus
      : "pending";
    return {
      id: stringColumn(row, "id"),
      conversationId: stringColumn(row, "conversation_id"),
      turnId: stringColumn(row, "turn_id"),
      userId: stringColumn(row, "user_id"),
      username: stringColumn(row, "username"),
      content: stringColumn(row, "content"),
      status,
      note: stringColumn(row, "note"),
      createdAt: stringColumn(row, "created_at"),
      updatedAt: stringColumn(row, "updated_at"),
    };
  }

  /**
   * 读取单轮对话的完整记录：轮次状态、生命周期、轨迹与执行步骤。
   * 校验轮次确实属于该对话，避免跨对话读取轨迹。
   */
  /**
   * 找当前轮之前最近一轮未完成（失败/取消/过期）的任务，供「继续」指令明确指向。
   * 只取有界字段，不把整段轨迹带进提示词。
   */
  previousIncompleteTurn(
    conversationId: string,
    beforeTurnId: string,
  ): { turnId: string; request: string; status: string; error: string; answer: string; createdAt: string } | undefined {
    const row = this.db.prepare(
      `SELECT t.id,t.request,t.status,t.last_error,t.created_at,m.content AS answer
       FROM conversation_turns t
       LEFT JOIN conversation_messages m ON m.id=t.message_id
       WHERE t.conversation_id=? AND t.id<>? AND t.role='assistant' AND t.status IN ('failed','cancelled','stale')
       ORDER BY t.created_at DESC,t.rowid DESC LIMIT 1`,
    ).get(conversationId, beforeTurnId) as
      | { id: string; request: string; status: string; last_error: string; answer: string | null; created_at: string }
      | undefined;
    return row ? {
      turnId: String(row.id),
      request: String(row.request),
      status: String(row.status),
      error: String(row.last_error ?? ""),
      answer: String(row.answer ?? ""),
      createdAt: String(row.created_at),
    } : undefined;
  }

  getConversationTurn(conversationId: string, turnId: string): ConversationTurn | undefined {
    const row = this.db.prepare(
      `SELECT * FROM conversation_turns WHERE id=? AND conversation_id=? AND role='assistant'`,
    ).get(turnId, conversationId) as Record<string, unknown> | undefined;
    const turn = row ? readConversationTurnRow(row) : undefined;
    if (!turn) return undefined;
    const messageId = turn.message_id;
    if (!messageId) throw new Error(`conversation turn "${turnId}" is missing its response message`);
    return {
      conversationId,
      messageId,
      turnId: turn.id,
      status: turn.status,
      request: turn.request,
      headSha: turn.head_sha,
      attemptCount: turn.attempt_count,
      createdAt: turn.created_at,
      updatedAt: turn.updated_at,
      lastError: turn.last_error,
      process: readConversationProcess(turn.process),
      timeline: this.readTurnTimeline(turnId),
      trajectory: this.readTrajectory({ turnId }),
      events: this.readExecutionSteps({ turnId }),
    };
  }

  /** Agent 回查当前会话历史时，把文本统一脱敏、压平并按字符上限截断。 */
  private agentText(value: unknown, limit: number): { text: string; truncated: boolean } {
    const raw = typeof value === "string" ? value : "";
    const clean = redactModelFacingText(raw).replace(/\s+/g, " ").trim();
    if (clean.length <= limit) return { text: clean, truncated: false };
    return { text: `${clean.slice(0, limit)}…`, truncated: true };
  }

  /**
   * 当前会话的轮次摘要，按创建顺序编号（序号 1 为最早一轮）；只返回已结束轮次，
   * 避免把运行中的半成品喂给模型。结果按序号从大到小（最新在前），before 是上一页
   * 最小序号，返回它之前的轮次。
   */
  listAgentTurns(conversationId: string, limit = 10, before?: number): AgentTurnSummary[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new Error("turn list limit must be between 1 and 20");
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new Error("turn cursor must be a positive integer");
    const total = (this.db.prepare(
      "SELECT COUNT(*) AS count FROM conversation_turns WHERE conversation_id=? AND role='assistant' AND status IN ('completed','failed','stale','cancelled')",
    ).get(conversationId) as { count: number }).count;
    const end = before === undefined ? total : Math.min(total, before - 1);
    const start = Math.max(1, end - limit + 1);
    if (end < start) return [];
    // 升序表里序号 i 位于位置 i-1；按降序取 [start,end] 需跳过 end 之后的 total-end 行。
    const rows = this.db.prepare(
      `SELECT t.id, t.status, t.created_at, t.request, m.content AS answer
       FROM conversation_turns t
       LEFT JOIN conversation_messages m ON m.id=t.message_id
       WHERE t.conversation_id=? AND t.role='assistant' AND t.status IN ('completed','failed','stale','cancelled')
       ORDER BY t.created_at DESC, t.rowid DESC LIMIT ? OFFSET ?`,
    ).all(conversationId, end - start + 1, total - end) as Record<string, unknown>[];
    return rows.map((row, offset) => {
      const request = this.agentText(row.request, 500);
      const answer = this.agentText(row.answer, 500);
      const status = stringColumn(row, "status");
      return {
        index: end - offset,
        turnId: stringColumn(row, "id"),
        status: isConversationTurnStatus(status) ? status : "failed",
        createdAt: stringColumn(row, "created_at"),
        request: request.text,
        answer: answer.text,
        truncated: request.truncated || answer.truncated,
      };
    });
  }

  /** 按序号读取当前会话某一轮的完整摘要与工具证据；序号越界返回 undefined。 */
  getAgentTurn(conversationId: string, index: number): AgentTurnDetail | undefined {
    if (!Number.isSafeInteger(index) || index < 1) throw new Error("turn index must be a positive integer");
    const total = (this.db.prepare(
      "SELECT COUNT(*) AS count FROM conversation_turns WHERE conversation_id=? AND role='assistant' AND status IN ('completed','failed','stale','cancelled')",
    ).get(conversationId) as { count: number }).count;
    if (index > total) return undefined;
    const row = this.db.prepare(
      `SELECT t.id, t.status, t.created_at, t.request, t.process, m.content AS answer
       FROM conversation_turns t
       LEFT JOIN conversation_messages m ON m.id=t.message_id
       WHERE t.conversation_id=? AND t.role='assistant' AND t.status IN ('completed','failed','stale','cancelled')
       ORDER BY t.created_at, t.rowid LIMIT 1 OFFSET ?`,
    ).get(conversationId, index - 1) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const request = this.agentText(row.request, 2_000);
    const answer = this.agentText(row.answer, 2_000);
    const turnId = stringColumn(row, "id");
    const evidence = this.getToolEvidence([turnId]);
    const tools = evidence.slice(0, 12).map((entry) => {
      const input = this.agentText(entry.input, 240);
      const output = this.agentText(entry.status === "failed" ? entry.error : entry.output, 240);
      return { name: entry.name, status: entry.status, input: input.text, output: output.text };
    });
    const notes = readConversationProcess(stringColumn(row, "process"))
      .filter((entry): entry is Extract<ConversationProcessEntry, { text: string }> =>
        "text" in entry && (entry.kind === "thinking" || entry.kind === "text" || entry.kind === "context" || entry.kind === "interjection"))
      .slice(0, 8)
      .map((entry) => this.agentText(entry.text, 300).text);
    const status = stringColumn(row, "status");
    return {
      index,
      turnId,
      status: isConversationTurnStatus(status) ? status : "failed",
      createdAt: stringColumn(row, "created_at"),
      request: request.text,
      answer: answer.text,
      tools,
      notes,
      truncated: request.truncated || answer.truncated || evidence.length > tools.length,
    };
  }

  /** 读取本轮绑定的上传附件；只返回仍然存在的行（可能已被用户删除）。 */
  getTurnUploads(turnId: string): ConversationUpload[] {
    const row = this.db.prepare("SELECT upload_ids FROM conversation_turns WHERE id=?").get(turnId) as
      { upload_ids: string } | undefined;
    if (!row) return [];
    let ids: unknown;
    try {
      ids = JSON.parse(row.upload_ids);
    } catch {
      return [];
    }
    if (!Array.isArray(ids)) return [];
    const result: ConversationUpload[] = [];
    for (const id of ids) {
      if (typeof id !== "string") continue;
      const upload = this.getConversationUpload(id);
      if (upload) result.push(upload);
    }
    return result;
  }

  /**
   * 会话内全部仍存在的附件及其来源轮次。每轮只挂载本轮附件会让早期附件在后续轮次
   * 完全不可见，这里提供全会话视图；只读根是运行时参数，不会因此增加提示词体积。
   */
  getConversationUploadRefs(conversationId: string): ConversationUploadRef[] {
    const uploads = this.listConversationUploads(conversationId);
    if (uploads.length === 0) return [];
    const turnRows = this.db.prepare(
      "SELECT id,upload_ids,request FROM conversation_turns WHERE conversation_id=? AND role='assistant'",
    ).all(conversationId) as Array<{ id: string; upload_ids: string; request: string }>;
    const owners = new Map<string, { turnId: string; request: string }>();
    for (const row of turnRows) {
      for (const id of parseStoredIds(row.upload_ids)) {
        owners.set(id, { turnId: row.id, request: row.request });
      }
    }
    return uploads
      .filter((upload) => owners.has(upload.id))
      .map((upload) => ({ upload, ...owners.get(upload.id)! }))
      .reverse();
  }

  /**
   * 读取整段对话的轨迹：把该对话全部轮次的轨迹与执行步骤合并成一条时间线，
   * 并按轮次创建时间给出分组边界。对话不存在时返回 undefined。
   */
  getConversationTurns(conversationId: string): ConversationTurns | undefined {
    if (!this.db.prepare("SELECT 1 FROM conversations WHERE id=?").get(conversationId)) return undefined;
    const turns = this.db.prepare(
      `SELECT * FROM conversation_turns
       WHERE conversation_id=? AND role='assistant'
       ORDER BY created_at,rowid`,
    ).all(conversationId).flatMap((value): ConversationTurnSegment[] => {
      const turn = readConversationTurnRow(value as Record<string, unknown>);
      if (!turn) return [];
      return [{
        turnId: turn.id,
        status: turn.status,
        request: turn.request,
        headSha: turn.head_sha,
        attemptCount: turn.attempt_count,
        createdAt: turn.created_at,
        updatedAt: turn.updated_at,
        lastError: turn.last_error,
      }];
    });
    if (turns.length === 0) return { conversationId, turns, trajectory: [], events: [] };
    const placeholders = turns.map(() => "?").join(",");
    const turnIds = turns.map((turn) => turn.turnId);
    return {
      conversationId,
      turns,
      // 同一对话的轮次内联串行执行，轨迹时间天然不重叠；这里仍按时间排序，便于直接渲染。
      trajectory: this.db
        .prepare(`SELECT * FROM conversation_trace WHERE sub_agent_run_id IS NULL AND turn_id IN (${placeholders}) ORDER BY started_at,id`)
        .all(...turnIds)
        .map((value) => readTrace(value as Record<string, unknown>)),
      events: this.db
        .prepare(`SELECT * FROM execution_steps WHERE turn_id IN (${placeholders}) ORDER BY started_at,id`)
        .all(...turnIds)
        .map((value) => readExecutionStep(value as Record<string, unknown>)),
    };
  }

  /**
   * 汇总整个对话的用量与耗时：逐轮统计模型/工具调用、Token 用量与耗时，
   * 再累加成对话级总计。数据来自该轮对话的轨迹记录，缺失字段按 0 处理。
   */
  getConversationStats(conversationId: string): ConversationStats | undefined {
    if (!this.db.prepare("SELECT 1 FROM conversations WHERE id=?").get(conversationId)) return undefined;
    const rows = this.db.prepare(
      `SELECT conversation_turns.id AS turn_id, conversation_turns.message_id AS message_id,
         conversation_turns.status AS turn_status, conversation_turns.request AS turn_request,
         conversation_turns.created_at AS turn_created_at, conversation_turns.updated_at AS turn_updated_at,
         COALESCE((SELECT SUM(CASE WHEN kind='llm' THEN 1 ELSE 0 END) FROM conversation_trace WHERE turn_id=conversation_turns.id), 0) AS model_calls,
         COALESCE((SELECT SUM(CASE WHEN kind='tool' THEN 1 ELSE 0 END) FROM conversation_trace WHERE turn_id=conversation_turns.id), 0) AS tool_calls,
         COALESCE((SELECT SUM(COALESCE(input_tokens, 0)) FROM conversation_trace WHERE turn_id=conversation_turns.id), 0) AS input_tokens,
         COALESCE((SELECT SUM(COALESCE(output_tokens, 0)) FROM conversation_trace WHERE turn_id=conversation_turns.id), 0) AS output_tokens
       FROM conversation_turns
       WHERE conversation_turns.conversation_id=? AND conversation_turns.role='assistant'
       ORDER BY conversation_turns.created_at,conversation_turns.rowid`,
    ).all(conversationId);

    const turns: ConversationTurnStats[] = rows.map((value) => {
      const row = value as Record<string, unknown>;
      const status = stringColumn(row, "turn_status");
      if (!isConversationTurnStatus(status)) {
        throw new Error(`SQLite conversation turn status "${status}" is invalid`);
      }
      const created = stringColumn(row, "turn_created_at");
      const updated = stringColumn(row, "turn_updated_at");
      return {
        messageId: stringColumn(row, "message_id"),
        turnId: stringColumn(row, "turn_id"),
        status,
        request: stringColumn(row, "turn_request"),
        createdAt: created,
        updatedAt: updated,
        durationMs: turnDurationMs(created, updated, terminalConversationTurn.has(status)),
        modelCalls: numberColumn(row, "model_calls"),
        toolCalls: numberColumn(row, "tool_calls"),
        inputTokens: numberColumn(row, "input_tokens"),
        outputTokens: numberColumn(row, "output_tokens"),
      };
    });

    const measured = turns.filter((turn) => turn.durationMs !== null);
    return {
      conversationId,
      turnCount: turns.length,
      completedTurns: turns.filter((turn) => turn.status === "completed").length,
      failedTurns: turns.filter((turn) => turn.status === "failed").length,
      activeTurns: turns.filter((turn) => !terminalConversationTurn.has(turn.status)).length,
      totalDurationMs: measured.reduce((sum, turn) => sum + (turn.durationMs ?? 0), 0),
      measuredTurns: measured.length,
      modelCalls: turns.reduce((sum, turn) => sum + turn.modelCalls, 0),
      toolCalls: turns.reduce((sum, turn) => sum + turn.toolCalls, 0),
      inputTokens: turns.reduce((sum, turn) => sum + turn.inputTokens, 0),
      outputTokens: turns.reduce((sum, turn) => sum + turn.outputTokens, 0),
      turns,
    };
  }

  /** 追加一条用户消息并创建对应轮次；已有排队或执行中的轮次时拒绝。 */
  addConversationMessage(conversationId: string, input: Omit<CreateConversationInput, "projectName">): CreatedConversationTurn {
    this.validateConversationInput({ ...input, projectName: "" });
    const result = this.db.prepare("SELECT 1 FROM conversations WHERE id=?").get(conversationId);
    if (!result) throw new Error(`conversation "${conversationId}" not found`);
    return this.transaction(() => {
      const activeTurn = this.db.prepare(
        "SELECT 1 FROM conversation_turns WHERE conversation_id=? AND role='assistant' AND status IN ('queued','running') LIMIT 1",
      ).get(conversationId);
      if (activeTurn) throw new Error("conversation already has an active turn");
      return this.enqueueConversationTurn(conversationId, input, new Date().toISOString());
    });
  }

  /** 在运行中的轮次里追加一条用户插话；不创建新轮次，避免打断已固定的快照。 */
  appendUserMessage(conversationId: string, content: string, turnId: string): void {
    const request = content.trim();
    if (!request || request.length > 20_000) throw new Error("conversation message must be between 1 and 20000 characters");
    const exists = this.db.prepare("SELECT 1 FROM conversations WHERE id=?").get(conversationId);
    if (!exists) throw new Error(`conversation "${conversationId}" not found`);
    this.transaction(() => {
      const active = this.db.prepare(
        "SELECT id,head_sha FROM conversation_turns WHERE conversation_id=? AND role='assistant' AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1",
      ).get(conversationId) as { id: string; head_sha: string } | undefined;
      if (!active || active.id !== turnId) throw new Error("conversation has no matching active turn");
      const now = new Date().toISOString();
      this.db.prepare(
        `INSERT INTO conversation_messages
           (id,conversation_id,role,kind,content,status,turn_id,head_sha,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
      ).run(randomUUID(), conversationId, "user", "interjection", request, "completed", turnId, active.head_sha, now, now);
      this.db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(now, conversationId);
    });
  }

  /** 列出某对话排队等待下一轮执行的补充消息，按 position 顺序。 */
  listFollowUps(conversationId: string): ConversationFollowUp[] {
    const rows = this.db.prepare(
      "SELECT id,conversation_id,content,position,created_at FROM conversation_followups WHERE conversation_id=? ORDER BY position,rowid",
    ).all(conversationId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      content: String(row.content),
      position: Number(row.position),
      createdAt: String(row.created_at),
    }));
  }

  createDraftUpload(input: Omit<DraftUpload, "createdAt">): DraftUpload {
    const createdAt = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO draft_uploads(id,owner_user_id,filename,mime,size_bytes,storage_path,sha256,created_at)
       VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      input.id, input.ownerUserId, input.filename, input.mime,
      input.sizeBytes, input.storagePath, input.sha256, createdAt,
    );
    return this.getDraftUpload(input.id, input.ownerUserId)!;
  }

  getDraftUpload(id: string, ownerUserId: string): DraftUpload | undefined {
    const row = this.db.prepare("SELECT * FROM draft_uploads WHERE id=? AND owner_user_id=?").get(id, ownerUserId) as
      Record<string, unknown> | undefined;
    return row ? {
      id: String(row.id), ownerUserId: String(row.owner_user_id), filename: String(row.filename),
      mime: String(row.mime), sizeBytes: Number(row.size_bytes), storagePath: String(row.storage_path),
      sha256: String(row.sha256), createdAt: String(row.created_at),
    } : undefined;
  }

  listDraftUploads(ownerUserId: string): DraftUpload[] {
    return (this.db.prepare(
      "SELECT * FROM draft_uploads WHERE owner_user_id=? ORDER BY created_at,id",
    ).all(ownerUserId) as Record<string, unknown>[]).map((row) => ({
      id: String(row.id), ownerUserId: String(row.owner_user_id), filename: String(row.filename),
      mime: String(row.mime), sizeBytes: Number(row.size_bytes), storagePath: String(row.storage_path),
      sha256: String(row.sha256), createdAt: String(row.created_at),
    }));
  }

  deleteDraftUpload(id: string, ownerUserId: string): boolean {
    return this.db.prepare("DELETE FROM draft_uploads WHERE id=? AND owner_user_id=?").run(id, ownerUserId).changes === 1;
  }

  /** 把认领后的附件绑定到首轮及其用户消息；新建对话的草稿附件在会话创建后调用。 */
  attachUploadsToTurn(turnId: string, uploadIds: readonly string[]): void {
    const snapshot = uploadIds.flatMap((id) => {
      const upload = this.getConversationUpload(id);
      return upload ? [{
        id: upload.id, filename: upload.filename, mime: upload.mime, sizeBytes: upload.sizeBytes,
      }] : [];
    });
    this.transaction(() => {
      this.db.prepare("UPDATE conversation_turns SET upload_ids=? WHERE id=?").run(JSON.stringify(uploadIds), turnId);
      this.db.prepare(
        "UPDATE conversation_messages SET upload_snapshot=? WHERE id=(SELECT user_message_id FROM conversation_turns WHERE id=?)",
      ).run(JSON.stringify(snapshot), turnId);
    });
  }

  /** 列出某对话的上传附件，按创建时间升序。 */
  listConversationUploads(conversationId: string): ConversationUpload[] {
    return (this.db.prepare(
      "SELECT * FROM conversation_uploads WHERE conversation_id=? ORDER BY created_at,id",
    ).all(conversationId) as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      ownerUserId: String(row.owner_user_id),
      filename: String(row.filename),
      mime: String(row.mime),
      sizeBytes: Number(row.size_bytes),
      storagePath: String(row.storage_path),
      sha256: String(row.sha256),
      createdAt: String(row.created_at),
    }));
  }

  /** 按 ID 读取上传附件；调用方必须再校验 conversationId 与 ownerUserId。 */
  getConversationUpload(id: string): ConversationUpload | undefined {
    const row = this.db.prepare("SELECT * FROM conversation_uploads WHERE id=?").get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      conversationId: String(row.conversation_id),
      ownerUserId: String(row.owner_user_id),
      filename: String(row.filename),
      mime: String(row.mime),
      sizeBytes: Number(row.size_bytes),
      storagePath: String(row.storage_path),
      sha256: String(row.sha256),
      createdAt: String(row.created_at),
    };
  }

  /** 写入一条上传附件元数据；调用方负责先落盘再写库。 */
  createConversationUpload(input: Omit<ConversationUpload, "createdAt"> & { createdAt?: string }): ConversationUpload {
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db.prepare(
      `INSERT INTO conversation_uploads(id,conversation_id,owner_user_id,filename,mime,size_bytes,storage_path,sha256,created_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
      input.id, input.conversationId, input.ownerUserId, input.filename, input.mime,
      input.sizeBytes, input.storagePath, input.sha256, createdAt,
    );
    return this.getConversationUpload(input.id)!;
  }

  deleteConversationUpload(id: string): boolean {
    return this.db.prepare("DELETE FROM conversation_uploads WHERE id=?").run(id).changes === 1;
  }

  /** 追加一条排队消息；数量有上限，避免误操作攒出过长的执行队列。 */
  enqueueFollowUp(conversationId: string, content: string): ConversationFollowUp {
    const text = content.trim();
    if (!text || text.length > 20_000) throw new Error("conversation message must be between 1 and 20000 characters");
    const exists = this.db.prepare("SELECT 1 FROM conversations WHERE id=?").get(conversationId);
    if (!exists) throw new Error(`conversation "${conversationId}" not found`);
    return this.transaction(() => {
      if (this.listFollowUps(conversationId).length >= 20) throw new Error("too many queued messages");
      const last = this.db.prepare(
        "SELECT position FROM conversation_followups WHERE conversation_id=? ORDER BY position DESC,rowid DESC LIMIT 1",
      ).get(conversationId) as { position: number } | undefined;
      const item: ConversationFollowUp = {
        id: randomUUID(),
        conversationId,
        content: text,
        position: (last?.position ?? -1) + 1,
        createdAt: new Date().toISOString(),
      };
      this.db.prepare(
        `INSERT INTO conversation_followups (id,conversation_id,content,position,created_at)
         VALUES (?,?,?,?,?)`,
      ).run(item.id, item.conversationId, item.content, item.position, item.createdAt);
      return item;
    });
  }

  /** 删除一条尚未执行的排队消息；只接受属于该对话的条目。 */
  removeFollowUp(conversationId: string, itemId: string): boolean {
    return this.db.prepare(
      "DELETE FROM conversation_followups WHERE conversation_id=? AND id=?",
    ).run(conversationId, itemId).changes > 0;
  }

  /** 与相邻条目交换位置，实现队列的上下移动。 */
  moveFollowUp(conversationId: string, itemId: string, direction: "up" | "down"): boolean {
    return this.transaction(() => {
      const items = this.listFollowUps(conversationId);
      const index = items.findIndex((item) => item.id === itemId);
      const other = direction === "up" ? index - 1 : index + 1;
      if (index < 0 || other < 0 || other >= items.length) return false;
      const current = items[index]!;
      const neighbor = items[other]!;
      const update = this.db.prepare("UPDATE conversation_followups SET position=? WHERE id=? AND conversation_id=?");
      update.run(neighbor.position, current.id, conversationId);
      update.run(current.position, neighbor.id, conversationId);
      return true;
    });
  }

  /** 原子取出队首并移除；执行方负责在失败时恢复。 */
  takeNextFollowUp(conversationId: string): ConversationFollowUp | undefined {
    return this.transaction(() => {
      const row = this.db.prepare(
        "SELECT id,conversation_id,content,position,created_at FROM conversation_followups WHERE conversation_id=? ORDER BY position,rowid LIMIT 1",
      ).get(conversationId) as Record<string, unknown> | undefined;
      if (!row) return undefined;
      this.db.prepare("DELETE FROM conversation_followups WHERE id=? AND conversation_id=?").run(String(row.id), conversationId);
      return {
        id: String(row.id),
        conversationId: String(row.conversation_id),
        content: String(row.content),
        position: Number(row.position),
        createdAt: String(row.created_at),
      };
    });
  }

  /** 把取出失败的消息放回队首。 */
  restoreFollowUp(conversationId: string, content: string): void {
    this.transaction(() => {
      this.db.prepare("UPDATE conversation_followups SET position=position+1 WHERE conversation_id=?").run(conversationId);
      this.db.prepare(
        `INSERT INTO conversation_followups (id,conversation_id,content,position,created_at)
         VALUES (?,?,?,?,?)`,
      ).run(randomUUID(), conversationId, content, 0, new Date().toISOString());
    });
  }

  /** 启动恢复用：找出仍有排队消息的对话。 */
  conversationsWithFollowUps(): string[] {
    return (this.db.prepare("SELECT DISTINCT conversation_id FROM conversation_followups").all() as { conversation_id: string }[])
      .map((row) => row.conversation_id);
  }

  /** 把 SQLite 行映射为计划任务；形状不满足时返回 undefined。 */
  private readScheduledTaskRow(row: Record<string, unknown>): ScheduledTask | undefined {
    const kind = String(row.kind ?? "");
    const status = String(row.status ?? "");
    if (kind !== "once" && kind !== "cron") return undefined;
    if (status !== "active" && status !== "paused" && status !== "done") return undefined;
    return {
      id: String(row.id),
      ownerUserId: String(row.owner_user_id ?? ""),
      conversationId: String(row.conversation_id ?? ""),
      prompt: String(row.prompt ?? ""),
      kind: kind as ScheduleKind,
      cron: String(row.cron ?? ""),
      timezone: String(row.timezone ?? "UTC"),
      runAt: String(row.run_at ?? ""),
      nextRunAt: String(row.next_run_at ?? ""),
      status: status as ScheduledTaskStatus,
      expiresAt: String(row.expires_at ?? ""),
      lastRunAt: String(row.last_run_at ?? ""),
      lastStatus: String(row.last_status ?? ""),
      lastError: String(row.last_error ?? ""),
      createdAt: String(row.created_at ?? ""),
      updatedAt: String(row.updated_at ?? ""),
    };
  }

  /** 创建计划任务；ID 为 8 字符短 ID，按 owner 隔离。 */
  createScheduledTask(input: {
    ownerUserId: string;
    conversationId: string;
    prompt: string;
    kind: ScheduleKind;
    cron: string;
    /** IANA 时区；缺省 UTC。 */
    timezone?: string;
    runAt: string;
    nextRunAt: string;
    expiresAt: string;
  }): ScheduledTask {
    const id = randomBytes(4).toString("hex");
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO scheduled_tasks(id,owner_user_id,conversation_id,prompt,kind,cron,timezone,run_at,next_run_at,status,expires_at,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id, input.ownerUserId, input.conversationId, input.prompt, input.kind, input.cron,
      input.timezone ?? "UTC", input.runAt, input.nextRunAt, "active", input.expiresAt, now, now,
    );
    return this.getScheduledTask(id)!;
  }

  /** 编辑任务的时间与内容；状态保持不变，避免改一次就意外重新启用已停用任务。 */
  updateScheduledTask(
    id: string,
    input: { prompt: string; kind: ScheduleKind; cron: string; timezone: string; runAt: string; nextRunAt: string; expiresAt: string },
  ): ScheduledTask | undefined {
    const changes = this.db.prepare(
      `UPDATE scheduled_tasks SET prompt=?,kind=?,cron=?,timezone=?,run_at=?,next_run_at=?,expires_at=?,updated_at=? WHERE id=?`,
    ).run(
      input.prompt, input.kind, input.cron, input.timezone, input.runAt,
      input.nextRunAt, input.expiresAt, new Date().toISOString(), id,
    ).changes;
    return changes === 1 ? this.getScheduledTask(id) : undefined;
  }

  getScheduledTask(id: string): ScheduledTask | undefined {
    const row = this.db.prepare("SELECT * FROM scheduled_tasks WHERE id=?").get(id) as Record<string, unknown> | undefined;
    return row ? this.readScheduledTaskRow(row) : undefined;
  }

  /** 列出某用户的计划任务（按创建时间）。 */
  listScheduledTasks(ownerUserId: string): ScheduledTask[] {
    return (this.db.prepare("SELECT * FROM scheduled_tasks WHERE owner_user_id=? ORDER BY created_at,id")
      .all(ownerUserId) as Record<string, unknown>[])
      .map((row) => this.readScheduledTaskRow(row))
      .filter((task): task is ScheduledTask => Boolean(task));
  }

  setScheduledTaskStatus(id: string, ownerUserId: string, status: ScheduledTaskStatus): boolean {
    return this.db.prepare("UPDATE scheduled_tasks SET status=?,updated_at=? WHERE id=? AND owner_user_id=?")
      .run(status, new Date().toISOString(), id, ownerUserId).changes === 1;
  }

  deleteScheduledTask(id: string, ownerUserId: string): boolean {
    return this.db.prepare("DELETE FROM scheduled_tasks WHERE id=? AND owner_user_id=?").run(id, ownerUserId).changes === 1;
  }

  /** 列出到期且启用的任务；只返回缺口，实际领取由 claimDueScheduledTask 原子完成。 */
  dueScheduledTasks(now: string): ScheduledTask[] {
    return (this.db.prepare(
      "SELECT * FROM scheduled_tasks WHERE status='active' AND next_run_at<=? ORDER BY next_run_at,id LIMIT 100",
    ).all(now) as Record<string, unknown>[])
      .map((row) => this.readScheduledTaskRow(row))
      .filter((task): task is ScheduledTask => Boolean(task));
  }

  /**
   * 原子领取一次到期：先把 next_run_at 推进到给定值再返回任务，避免同一触发被重复执行。
   * 一次性任务同时置为 done（执行完由 completeScheduledTask 删除）。
   */
  claimDueScheduledTask(id: string, expectedNextRunAt: string, advancedNextRunAt: string): ScheduledTask | undefined {
    return this.transaction(() => {
      const changes = this.db.prepare(
        "UPDATE scheduled_tasks SET next_run_at=?,last_run_at=?,updated_at=? WHERE id=? AND status='active' AND next_run_at=?",
      ).run(advancedNextRunAt, new Date().toISOString(), new Date().toISOString(), id, expectedNextRunAt).changes;
      return changes === 1 ? this.getScheduledTask(id) : undefined;
    });
  }

  /**
   * 任务执行/错过后写运行记录。一次性任务标记为 done 而不是删除，保留运行历史与对话入口；
   * 循环任务只更新最近状态，下次触发时间保持原样。
   */
  completeScheduledTask(input: {
    id: string;
    status: string;
    turnId: string;
    error: string;
    /** 一次性任务：结束后置为 done 并清掉下次触发时间。 */
    finish: boolean;
    finishedAt: string;
  }): void {
    this.transaction(() => {
      const error = redactSensitiveText(input.error).slice(0, 8000);
      this.db.prepare(
        "INSERT INTO scheduled_task_runs(task_id,started_at,finished_at,status,turn_id,error) VALUES(?,?,?,?,?,?)",
      ).run(input.id, input.finishedAt, input.finishedAt, input.status, input.turnId, error);
      if (input.finish) {
        this.db.prepare(
          "UPDATE scheduled_tasks SET status='done',next_run_at=?,last_run_at=?,last_status=?,last_error=?,updated_at=? WHERE id=?",
        ).run(input.finishedAt, input.finishedAt, input.status, error, input.finishedAt, input.id);
      } else {
        this.db.prepare(
          "UPDATE scheduled_tasks SET last_run_at=?,last_status=?,last_error=?,updated_at=? WHERE id=?",
        ).run(input.finishedAt, input.status, error, input.finishedAt, input.id);
      }
    });
  }

  /** 启动恢复：把过期的 next_run_at 直接推进到 givenAfter，避免重启后批量补跑。 */
  advanceOverdueScheduledTasks(now: string, nextRunAt: string): number {
    return this.db.prepare(
      "UPDATE scheduled_tasks SET next_run_at=?,updated_at=? WHERE status='active' AND next_run_at<=?",
    ).run(nextRunAt, now, now).changes as number;
  }

  /** 恢复单个任务时把已错过的触发时间推到未来，避免恢复后立即补跑。 */
  advanceScheduledTaskIfOverdue(id: string, now: string, nextRunAt: string): boolean {
    return this.db.prepare(
      "UPDATE scheduled_tasks SET next_run_at=?,updated_at=? WHERE id=? AND status='active' AND next_run_at<=?",
    ).run(nextRunAt, now, id, now).changes === 1;
  }

  listScheduledTaskRuns(taskId: string, limit = 20): ScheduledTaskRun[] {
    return (this.db.prepare(
      "SELECT * FROM scheduled_task_runs WHERE task_id=? ORDER BY started_at DESC,id DESC LIMIT ?",
    ).all(taskId, limit) as Record<string, unknown>[]).map((row) => ({
      id: Number(row.id),
      taskId: String(row.task_id),
      startedAt: String(row.started_at),
      finishedAt: String(row.finished_at),
      status: String(row.status),
      turnId: String(row.turn_id ?? ""),
      error: String(row.error ?? ""),
    }));
  }

  /** 领取指定的排队轮次并置为运行中，同时累加尝试次数；不可领取时返回 undefined。 */
  claimConversationTurn(turnId: string): ConversationTurnContext | undefined {
    return this.transaction(() => {
      const row = this.db.prepare(
        "SELECT * FROM conversation_turns WHERE id=? AND role='assistant' AND status='queued'",
      ).get(turnId) as Record<string, unknown> | undefined;
      const turn = row ? readConversationTurnRow(row) : undefined;
      if (!turn) return undefined;
      const now = new Date().toISOString();
      const claimed = this.db.prepare(
        "UPDATE conversation_turns SET status='running',attempt_count=attempt_count+1,updated_at=? WHERE id=? AND status='queued'",
      ).run(now, turn.id);
      if (claimed.changes !== 1) return undefined;
      if (turn.message_id) {
        this.db.prepare("UPDATE conversation_messages SET status='running',updated_at=? WHERE id=?").run(now, turn.message_id);
      }
      this.insertAudit(turn.actor_id, "conversation_turn", turn.id, "queued->running", now);
      const conversation = this.db.prepare("SELECT * FROM conversations WHERE id=?").get(turn.conversation_id) as
        | Record<string, unknown>
        | undefined;
      if (!conversation) throw new Error(`conversation "${turn.conversation_id}" not found`);
      const history = this.db.prepare(
        `SELECT id, role, content, turn_id FROM conversation_messages
         WHERE conversation_id=? AND status IN ('completed','failed') AND id <> ? AND id <> ?
         ORDER BY created_at,rowid`,
      ).all(turn.conversation_id, turn.message_id ?? "", turn.user_message_id ?? "") as { id: string; role: string; content: string; turn_id: string | null }[];
      const summaryMessageId = stringColumn(conversation, "summary_message_id");
      const mode = stringColumn(conversation, "mode");
      if (!isConversationMode(mode)) throw new Error(`SQLite conversation mode "${mode}" is invalid`);
      // 摘要覆盖到的消息不再注入原文：它们已被压缩成 summary，重复注入只会浪费预算。
      const summaryIndex = summaryMessageId
        ? history.findIndex((item) => item.id === summaryMessageId)
        : -1;
      const recent = summaryIndex >= 0 ? history.slice(summaryIndex + 1) : history;
      return {
        turnId: turn.id,
        conversationId: turn.conversation_id,
        projectId: numberColumn(conversation, "project_id"),
        projectName: stringColumn(conversation, "project_name"),
        targetBranch: stringColumn(conversation, "target_branch"),
        mode,
        headSha: turn.head_sha,
        actorId: turn.actor_id,
        request: turn.request,
        attempt: turn.attempt_count + 1,
        history: recent
          .filter((item) => item.role === "user" || item.role === "assistant")
          .map((item) => ({
            id: item.id,
            role: item.role as "user" | "assistant",
            content: item.content,
            ...(item.turn_id ? { turnId: item.turn_id } : {}),
          })),
        summary: stringColumn(conversation, "summary") || null,
        summaryMessageId: summaryMessageId || null,
      };
    });
  }

  /** 记录一次对话轮次尝试的失败，并把轮次状态置为指定终态。 */
  failConversationTurn(
    turnId: string,
    status: Exclude<ConversationTurnStatus, "queued" | "running" | "completed">,
    error: string,
    answer?: string,
  ): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM conversation_turns WHERE id=?").get(turnId) as
        | Record<string, unknown>
        | undefined;
      const turn = row ? readConversationTurnRow(row) : undefined;
      if (!turn) throw new Error(`conversation turn "${turnId}" not found`);
      const result = this.db.prepare(
        "UPDATE conversation_turns SET status=?,last_error=?,updated_at=? WHERE id=? AND status='running'",
      ).run(status, error.slice(0, 4096), now, turnId);
      if (result.changes !== 1) throw new Error(`conversation turn "${turnId}" is not running`);
      this.insertAudit(turn.actor_id, "conversation_turn", turnId, `running->${status}`, now);
      if (turn.message_id) {
        this.db.prepare(
          "UPDATE conversation_messages SET content=?,status='failed',updated_at=? WHERE id=?",
        ).run((answer ?? error).slice(0, 20_000), now, turn.message_id);
      }
      this.db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(now, turn.conversation_id);
    });
  }

  /** 完成一轮对话：写入助手回复正文并把轮次置为完成。 */
  finishConversationTurn(
    turnId: string,
    content: string,
    model = "",
    suggestions: readonly string[] = [],
    cacheTokens: { read: number; write: number } = { read: 0, write: 0 },
  ): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM conversation_turns WHERE id=?").get(turnId) as
        | Record<string, unknown>
        | undefined;
      const turn = row ? readConversationTurnRow(row) : undefined;
      if (!turn) throw new Error(`conversation turn "${turnId}" not found`);
      const result = this.db.prepare(
        `UPDATE conversation_turns
         SET status='completed',last_error='',model=?,updated_at=?,cache_read_tokens=?,cache_write_tokens=?
         WHERE id=? AND status='running'`,
      ).run(model, now, Math.max(0, cacheTokens.read), Math.max(0, cacheTokens.write), turnId);
      if (result.changes !== 1) throw new Error(`conversation turn "${turnId}" is not running`);
      this.insertAudit(turn.actor_id, "conversation_turn", turnId, "running->completed", now);
      if (turn.message_id) {
        this.db.prepare(
          "UPDATE conversation_messages SET content=?,status='completed',suggestions=?,updated_at=? WHERE id=?",
        ).run(content, JSON.stringify(suggestions), now, turn.message_id);
      }
      this.db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(now, turn.conversation_id);
    });
  }

  /**
   * 保存对话的滚动摘要，并记录摘要覆盖到的消息边界。只向前推进：传入的
   * `summaryMessageId` 早于或等于当前边界时忽略，避免并发轮次把摘要回退。
   */
  saveConversationSummary(
    conversationId: string,
    summary: string,
    summaryMessageId: string | null,
  ): void {
    // 摘要由模型从工具输出生成，可能原样带出凭证；写入前按文本规则脱敏。
    const trimmed = redactSensitiveText(summary).trim().slice(0, maxConversationSummaryCharacters);
    if (!trimmed) return;
    this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM conversations WHERE id=?").get(conversationId) as
        | Record<string, unknown>
        | undefined;
      if (!row) throw new Error(`conversation "${conversationId}" not found`);
      const currentMessageId = stringColumn(row, "summary_message_id");
      if (currentMessageId && summaryMessageId) {
        const boundary = this.db.prepare(
          `SELECT id FROM conversation_messages WHERE conversation_id=? AND id IN (?,?)
           ORDER BY created_at,rowid`,
        ).all(conversationId, currentMessageId, summaryMessageId) as { id: string }[];
        // 新边界若不在旧边界之后，说明摘要不会推进，直接放弃写入。
        if (boundary.length === 2 && boundary[0]!.id !== summaryMessageId) return;
        if (boundary.length === 0) return;
      }
      this.db.prepare(
        "UPDATE conversations SET summary=?,summary_message_id=?,updated_at=? WHERE id=?",
      ).run(trimmed, summaryMessageId ?? "", new Date().toISOString(), conversationId);
    });
  }

  /**
   * 推进会话的同步基线。只在值变化时写入，且不改 updated_at（发布动作不应把对话排到列表最前）。
   * 调用方负责保证顺序：仅在成功 publish 到目标分支或新轮次确认远端快照后推进。
   */
  setConversationBaseSha(conversationId: string, sha: string, branch: string): void {
    if (!/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(sha)) throw new Error("conversation base SHA is invalid");
    if (!branch.trim() || branch.length > 255) throw new Error("conversation base branch is invalid");
    this.db.prepare("UPDATE conversations SET base_sha=?,base_branch=? WHERE id=? AND (base_sha<>? OR base_branch<>?)")
      .run(sha, branch, conversationId, sha, branch);
  }

  /**
   * 保存模型生成的对话标题。只写入一次：已有标题时忽略，避免后续轮次把标题改掉，
   * 也避免与并发的首轮生成相互覆盖。
   */
  saveConversationTitle(conversationId: string, title: string): void {
    const trimmed = title.trim().replaceAll(/\s+/g, " ").slice(0, maxConversationTitleCharacters);
    if (!trimmed) return;
    this.transaction(() => {
      const row = this.db.prepare("SELECT title FROM conversations WHERE id=?").get(conversationId) as
        | { title: string }
        | undefined;
      if (!row) throw new Error(`conversation "${conversationId}" not found`);
      if (row.title) return;
      this.db.prepare("UPDATE conversations SET title=?,updated_at=? WHERE id=?")
        .run(trimmed, new Date().toISOString(), conversationId);
    });
  }

  /**
   * 用 LLM 精炼后的标题覆盖创建时的临时标题；失败不影响会话。
   */
  refineConversationTitle(conversationId: string, title: string): void {
    const trimmed = title.trim().replaceAll(/\s+/g, " ").slice(0, maxConversationTitleCharacters);
    if (!trimmed) return;
    this.db.prepare("UPDATE conversations SET title=?,updated_at=? WHERE id=?")
      .run(trimmed, new Date().toISOString(), conversationId);
  }

  /** 读取 Agent 控制台可覆盖的运行时设置；键不存在时返回 undefined。 */
  getRuntimeSetting(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM runtime_settings WHERE key=?").get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  /** 写入运行时设置并返回写入时间；空值表示删除该覆盖项。actor 记录控制台操作者。 */
  setRuntimeSetting(key: string, value: string | null, actor = ""): string {
    const now = new Date().toISOString();
    if (value === null) {
      this.db.prepare("DELETE FROM runtime_settings WHERE key=?").run(key);
      return now;
    }
    this.db.prepare(
      `INSERT INTO runtime_settings (key,value,updated_at,updated_by) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
    ).run(key, value, now, actor);
    return now;
  }

  /** 列出全部运行时设置覆盖项，键按字典序。 */
  listRuntimeSettings(): { key: string; value: string; updatedAt: string; updatedBy: string }[] {
    const rows = this.db.prepare(
      "SELECT key,value,updated_at,updated_by FROM runtime_settings ORDER BY key",
    ).all() as { key: string; value: string; updated_at: string; updated_by: string }[];
    return rows.map((row) => ({
      key: row.key,
      value: row.value,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
    }));
  }

  /** 按 GitLab 用户 ID 创建或更新本地用户，返回带解密令牌的用户。 */
  upsertUser(identity: GitLabIdentity, cipher: TokenCipher): AuthUser {
    return this.transaction(() => {
      const now = new Date().toISOString();
      const existing = this.db
        .prepare("SELECT id,disabled FROM users WHERE gitlab_user_id=?")
        .get(identity.gitlabUserId) as { id: string; disabled: number } | undefined;
      const userId = existing?.id ?? randomUUID();
      const accessToken = cipher.encrypt(identity.accessToken);
      const refreshToken = cipher.encrypt(identity.refreshToken);
      if (existing) {
        // 被禁用用户重新登录时绝不恢复令牌：保持吊销状态，由登录流程直接拒绝。
        if (existing.disabled === 1) return this.readUser(userId, cipher)!;
        this.db.prepare(
          `UPDATE users SET username=?,name=?,avatar_url=?,access_token=?,refresh_token=?,token_expires_at=?,updated_at=? WHERE id=?`,
        ).run(identity.username, identity.name, identity.avatarUrl, accessToken, refreshToken, identity.expiresAt, now, userId);
      } else {
        const firstUser = (this.db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count === 0;
        this.db.prepare(
          `INSERT INTO users(id,gitlab_user_id,username,name,avatar_url,access_token,refresh_token,token_expires_at,is_admin,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(userId, identity.gitlabUserId, identity.username, identity.name, identity.avatarUrl, accessToken, refreshToken, identity.expiresAt, firstUser ? 1 : 0, now, now);
      }
      const saved = this.readUser(userId, cipher);
      if (!saved) throw new Error(`user "${userId}" disappeared after upsert`);
      return saved;
    });
  }

  /** 读取用户并解密令牌；用户不存在时返回 undefined。 */
  readUser(userId: string, cipher: TokenCipher): AuthUser | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE id=?").get(userId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      gitlabUserId: Number(row.gitlab_user_id),
      username: String(row.username),
      name: String(row.name ?? ""),
      avatarUrl: String(row.avatar_url ?? ""),
      accessToken: cipher.decrypt(String(row.access_token ?? "")),
      refreshToken: cipher.decrypt(String(row.refresh_token ?? "")),
      tokenExpiresAt: Number(row.token_expires_at ?? 0),
      isAdmin: row.is_admin === 1 || row.is_admin === true,
      disabled: row.disabled === 1 || row.disabled === true,
      lastLoginAt: String(row.last_login_at ?? ""),
    };
  }

  /** 按 ID 取用户公开身份；用于提交署名，不触碰令牌。 */
  /** 读取用户偏好；数据库中意外出现非法值时回退到跟随系统。 */
  getUserPreferences(userId: string): UserPreferences {
    const row = this.db.prepare("SELECT locale_mode,theme_mode,sticky_question FROM users WHERE id=?").get(userId) as
      | { locale_mode: string; theme_mode: string; sticky_question: number }
      | undefined;
    const localeMode = row?.locale_mode;
    const themeMode = row?.theme_mode;
    return {
      localeMode: localeMode === "en" || localeMode === "zh-CN" ? localeMode : "system",
      themeMode: themeMode === "light" || themeMode === "dark" ? themeMode : "system",
      stickyQuestion: row?.sticky_question !== 0,
    };
  }

  /** 保存用户偏好；未知用户返回 false。 */
  setUserPreferences(userId: string, preferences: UserPreferences): boolean {
    return this.db.prepare("UPDATE users SET locale_mode=?,theme_mode=?,sticky_question=? WHERE id=?")
      .run(preferences.localeMode, preferences.themeMode, preferences.stickyQuestion ? 1 : 0, userId).changes === 1;
  }

  getManagedUser(userId: string): ManagedUser | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE id=?").get(userId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      gitlabUserId: Number(row.gitlab_user_id),
      username: String(row.username),
      name: String(row.name ?? ""),
      avatarUrl: String(row.avatar_url ?? ""),
      isAdmin: row.is_admin === 1 || row.is_admin === true,
      disabled: row.disabled === 1 || row.disabled === true,
      lastLoginAt: String(row.last_login_at ?? ""),
    };
  }

  /** 列出全部登录用户，供管理员管理。 */
  listUsers(): ManagedUser[] {
    return (this.db.prepare("SELECT * FROM users ORDER BY created_at,id").all() as Record<string, unknown>[])
      .map((row) => ({
        id: String(row.id),
        gitlabUserId: Number(row.gitlab_user_id),
        username: String(row.username),
        name: String(row.name ?? ""),
        avatarUrl: String(row.avatar_url ?? ""),
        isAdmin: row.is_admin === 1 || row.is_admin === true,
        disabled: row.disabled === 1 || row.disabled === true,
        lastLoginAt: String(row.last_login_at ?? ""),
      }));
  }

  /**
   * 设置或取消管理员；不允许取消最后一个管理员，也不允许操作者取消自己的管理员身份。
   * actorId 为发起操作的用户 ID（可选，非 HTTP 路径可省略）。
   */
  setUserAdmin(userId: string, admin: boolean, actorId?: string): boolean {
    const existing = this.db.prepare("SELECT is_admin FROM users WHERE id=?").get(userId) as
      | { is_admin: number }
      | undefined;
    if (!existing) return false;
    if (!admin && actorId && actorId === userId) {
      throw new Error("you cannot revoke your own administrator access");
    }
    if (!admin && existing.is_admin === 1) {
      const count = (this.db.prepare("SELECT COUNT(*) AS count FROM users WHERE is_admin=1").get() as { count: number }).count;
      if (count <= 1) throw new Error("at least one administrator is required");
    }
    this.db.prepare("UPDATE users SET is_admin=?,updated_at=? WHERE id=?")
      .run(admin ? 1 : 0, new Date().toISOString(), userId);
    return true;
  }

  /**
   * 禁用或恢复用户。禁用会清空令牌并删除该用户全部会话，使其立即无法调用接口；
   * 管理员账号必须先取消管理员身份才能禁用。返回是否命中用户。
   */
  setUserDisabled(userId: string, disabled: boolean): boolean {
    const existing = this.db.prepare("SELECT is_admin FROM users WHERE id=?").get(userId) as
      | { is_admin: number }
      | undefined;
    if (!existing) return false;
    if (disabled && existing.is_admin === 1) {
      throw new Error("an administrator must be demoted before being disabled");
    }
    return this.transaction(() => {
      const now = new Date().toISOString();
      if (disabled) {
        this.db.prepare(
          "UPDATE users SET disabled=1,access_token='',refresh_token='',token_expires_at=0,updated_at=? WHERE id=?",
        ).run(now, userId);
        this.db.prepare("DELETE FROM user_sessions WHERE user_id=?").run(userId);
      } else {
        this.db.prepare("UPDATE users SET disabled=0,updated_at=? WHERE id=?").run(now, userId);
      }
      return true;
    });
  }

  /** 更新令牌（刷新后调用）；令牌字段存密文。 */
  updateUserTokens(userId: string, identity: GitLabIdentity, cipher: TokenCipher): void {
    this.db.prepare(
      "UPDATE users SET access_token=?,refresh_token=?,token_expires_at=?,updated_at=? WHERE id=?",
    ).run(cipher.encrypt(identity.accessToken), cipher.encrypt(identity.refreshToken), identity.expiresAt, new Date().toISOString(), userId);
  }

  /** 记录一次成功登录的时间（OAuth 回调创建会话时调用；令牌刷新与测试 upsert 不算登录）。 */
  touchUserLogin(userId: string): void {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE users SET last_login_at=?,updated_at=? WHERE id=?").run(now, now, userId);
  }

  createUserSession(userId: string, expiresAt: number): string {
    const id = randomUUID();
    this.db.prepare("INSERT INTO user_sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)")
      .run(id, userId, new Date().toISOString(), expiresAt);
    return id;
  }

  readUserSession(sessionId: string): { userId: string; expiresAt: number } | undefined {
    const row = this.db.prepare("SELECT user_id,expires_at FROM user_sessions WHERE id=? AND expires_at>?")
      .get(sessionId, Date.now()) as { user_id: string; expires_at: number } | undefined;
    return row ? { userId: String(row.user_id), expiresAt: Number(row.expires_at) } : undefined;
  }

  deleteUserSession(sessionId: string): void {
    this.db.prepare("DELETE FROM user_sessions WHERE id=?").run(sessionId);
  }

  /** 读取或生成本地加密主密钥；密钥保存在 SQLite，不依赖环境变量。 */
  getOrCreateSessionSecret(): string {
    const existing = this.getRuntimeSetting("system_session_secret");
    if (existing) return existing;
    return this.transaction(() => {
      const fresh = `${randomUUID()}${randomUUID()}`;
      this.db.prepare(
        "INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)",
      ).run("system_session_secret", fresh, new Date().toISOString(), "system");
      return fresh;
    });
  }

  /** 读取最近的审计记录（写入顺序倒序），供运维排查与测试断言。 */
  listAuditEvents(limit = 100): {
    actorId: number;
    action: string;
    resource: string;
    result: string;
    createdAt: string;
  }[] {
    const rows = this.db.prepare(
      "SELECT actor_id,action,resource,result,created_at FROM audit_events ORDER BY id DESC LIMIT ?",
    ).all(limit) as {
      actor_id: number;
      action: string;
      resource: string;
      result: string;
      created_at: string;
    }[];
    return rows.map((row) => ({
      actorId: row.actor_id,
      action: row.action,
      resource: row.resource,
      result: row.result,
      createdAt: row.created_at,
    }));
  }

  /** 读取某会话的命令执行历史（来自审计事件），最新在前；result 形如 backend:exitCode:commandPreview。 */
  listExecutionHistory(conversationId: string, limit = 100): Array<{
    turnId: string;
    command: string;
    backend: string;
    exitCode: number | null;
    createdAt: string;
  }> {
    const rows = this.db.prepare(
      `SELECT resource, result, created_at FROM audit_events
       WHERE action='command_execution' AND resource LIKE ? ORDER BY id DESC LIMIT ?`,
    ).all(`${conversationId}:%`, limit) as { resource: string; result: string; created_at: string }[];
    return rows.flatMap((row) => {
      const turnId = row.resource.slice(conversationId.length + 1);
      const separator = row.result.indexOf(":");
      const second = row.result.indexOf(":", separator + 1);
      if (separator < 0 || second < 0) return [];
      const backend = row.result.slice(0, separator);
      const rawExit = row.result.slice(separator + 1, second);
      const command = row.result.slice(second + 1);
      const exitCode = rawExit === "aborted" ? null : Number(rawExit);
      return [{
        turnId,
        command,
        backend,
        exitCode: Number.isSafeInteger(exitCode) ? exitCode : null,
        createdAt: stringColumn(row, "created_at"),
      }];
    });
  }

  /**
   * 记录一次运行时设置变更。设置不属于 GitLab 用户，actor_id 固定为 0，
   * 控制台操作者写入 resource；结果保存「旧值->新值」摘要，便于审计回溯。
   */
  recordSettingsAudit(actor: string, changes: Record<string, string>): void {
    const keys = Object.keys(changes).sort();
    if (keys.length === 0) return;
    const summary = keys.map((key) => `${key}: ${changes[key]}`).join("; ").slice(0, 4_000);
    this.insertAudit(0, "update_settings", `settings:${actor || "ops-console"}`, summary);
  }

  /** 归档或取消归档一个对话；已归档的对话仍可通过详情接口读取。 */
  setConversationArchived(conversationId: string, archived: boolean): boolean {
    const result = this.db.prepare("UPDATE conversations SET archived=?,updated_at=? WHERE id=?")
      .run(archived ? 1 : 0, new Date().toISOString(), conversationId);
    return result.changes === 1;
  }

  /** 删除一个对话及其轮次、消息、轨迹与上下文快照（显式删除，不依赖连接级外键开关）。 */
  deleteConversation(conversationId: string): boolean {
    return this.transaction(() => {
      const turnIds = (this.db.prepare("SELECT id FROM conversation_turns WHERE conversation_id=?")
        .all(conversationId) as { id: string }[]).map((row) => row.id);
      if (turnIds.length > 0) {
        const placeholders = turnIds.map(() => "?").join(",");
        this.db.prepare(`DELETE FROM conversation_trace WHERE turn_id IN (${placeholders})`).run(...turnIds);
        this.db.prepare(`DELETE FROM execution_steps WHERE turn_id IN (${placeholders})`).run(...turnIds);
      }
      this.db.prepare("DELETE FROM conversation_messages WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_followups WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_uploads WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_feedback WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_context_snapshots WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_sessions WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_plans WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_goals WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_push_compensations WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_acp_state WHERE conversation_id=?").run(conversationId);
      this.db.prepare("DELETE FROM conversation_turns WHERE conversation_id=?").run(conversationId);
      return this.db.prepare("DELETE FROM conversations WHERE id=?").run(conversationId).changes === 1;
    });
  }

  /** 各项目的会话活跃度，供仓库搜索排序；旧数据也计入，只是时间衰减会很低。 */
  projectActivity(): Map<number, { lastConversationAt: string; conversationCount: number }> {
    const rows = this.db.prepare(
      "SELECT project_id, MAX(updated_at) AS last_at, COUNT(*) AS total FROM conversations WHERE project_id > 0 GROUP BY project_id",
    ).all() as { project_id: number; last_at: string; total: number }[];
    return new Map(rows.map((row) => [
      row.project_id,
      { lastConversationAt: String(row.last_at), conversationCount: Number(row.total) },
    ]));
  }

  /**
   * 指定项目内各分支的会话活跃度，供分支搜索排序；与 projectActivity 同口径。
   */
  branchActivity(projectId: number): Map<string, { lastConversationAt: string; conversationCount: number }> {
    const rows = this.db.prepare(
      "SELECT target_branch, MAX(updated_at) AS last_at, COUNT(*) AS total FROM conversations WHERE project_id=? AND target_branch<>'' GROUP BY target_branch",
    ).all(projectId) as { target_branch: string; last_at: string; total: number }[];
    return new Map(rows.map((row) => [
      String(row.target_branch),
      { lastConversationAt: String(row.last_at), conversationCount: Number(row.total) },
    ]));
  }

  /** 保存一轮对话的过程快照（思考、中间回复、工具调用），与落库回答分开存放。 */
  saveConversationTurnProcess(turnId: string, entries: readonly ConversationProcessEntry[]): void {
    const serialized = JSON.stringify(sanitizeConversationProcess(entries));
    this.db.prepare("UPDATE conversation_turns SET process=? WHERE id=?").run(serialized, turnId);
  }

  /** 标记对话轮次为取消；已结束的轮次保持原状。 */
  cancelConversationTurn(turnId: string, content: string, answer?: string): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM conversation_turns WHERE id=?").get(turnId) as
        | Record<string, unknown>
        | undefined;
      const turn = row ? readConversationTurnRow(row) : undefined;
      if (!turn) throw new Error(`conversation turn "${turnId}" not found`);
      const result = this.db.prepare(
        "UPDATE conversation_turns SET status='cancelled',last_error=?,updated_at=? WHERE id=? AND status IN ('queued','running')",
      ).run(content.slice(0, 4096), now, turnId);
      if (result.changes !== 1) return;
      this.insertAudit(turn.actor_id, "conversation_turn", turnId, `${turn.status}->cancelled`, now);
      if (turn.message_id) {
        this.db.prepare(
          "UPDATE conversation_messages SET content=?,status='failed',updated_at=? WHERE id=?",
        ).run((answer ?? content).slice(0, 20_000), now, turn.message_id);
      }
      this.db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(now, turn.conversation_id);
    });
  }

  /** 列出上次进程退出时未落终态的轮次，供 Server 用会话已保存的条目续跑。 */
  listInterruptedConversationTurns(): Array<{ turnId: string; conversationId: string }> {
    const rows = this.db.prepare(
      "SELECT id,conversation_id FROM conversation_turns WHERE role='assistant' AND status IN ('queued','running') ORDER BY created_at ASC",
    ).all() as { id: string; conversation_id: string }[];
    return rows.map((row) => ({ turnId: row.id, conversationId: row.conversation_id }));
  }

  /**
   * 把上次进程退出时残留的执行中轮次重置为排队，等待启动恢复重放。
   * 会话条目已在执行结束时落盘，重放会复用真实的 tool_use/tool_result 链。
   */
  recoverInterruptedConversationTurns(): number {
    const now = new Date().toISOString();
    return this.transaction(() => {
      const rows = this.db.prepare(
        "SELECT id,conversation_id,actor_id FROM conversation_turns WHERE role='assistant' AND status='running'",
      ).all() as { id: string; conversation_id: string; actor_id: number }[];
      for (const turn of rows) {
        this.db.prepare(
          "UPDATE conversation_turns SET status='queued',last_error='',updated_at=? WHERE id=? AND status='running'",
        ).run(now, turn.id);
        this.db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(now, turn.conversation_id);
        this.insertAudit(turn.actor_id, "conversation_turn", turn.id, "running->queued", now);
      }
      return rows.length;
    });
  }

  private validateConversationInput(input: CreateConversationInput): void {
    if (!Number.isSafeInteger(input.projectId) || input.projectId < 1) throw new Error("project ID must be positive");
    if (!input.targetBranch.trim() || input.targetBranch.length > 255) throw new Error("target branch is invalid");
    if (!/^[a-f0-9]{40,64}$/i.test(input.headSha)) throw new Error("conversation head SHA is invalid");
    if (input.baseSha !== undefined && !/^[a-f0-9]{40,64}$/i.test(input.baseSha)) throw new Error("conversation base SHA is invalid");
    if (!Number.isSafeInteger(input.actorId) || input.actorId < 0) throw new Error("actor ID is invalid");
    if (input.projectName.length > 255) throw new Error("conversation labels are too long");
    if (input.mode !== undefined && !isConversationMode(input.mode)) throw new Error("conversation mode is invalid");
    if (!input.request.trim() || input.request.length > 20_000) throw new Error("conversation message must be between 1 and 20000 characters");
  }

  private enqueueConversationTurn(
    conversationId: string,
    input: Omit<CreateConversationInput, "projectName">,
    now: string,
  ): CreatedConversationTurn {
    const turnId = randomUUID();
    const userMessageId = randomUUID();
    const responseId = randomUUID();
    const request = input.request.trim();
    // 消息自带附件快照：附件表后续被删也不影响历史消息展示。
    const attachmentSnapshot = JSON.stringify((input.uploadIds ?? []).flatMap((id) => {
      const upload = this.getConversationUpload(id);
      if (!upload || upload.conversationId !== conversationId) return [];
      return [{
        id: upload.id, filename: upload.filename, mime: upload.mime, sizeBytes: upload.sizeBytes,
      }];
    }));
    this.db.prepare(
      `INSERT INTO conversation_turns
         (id,conversation_id,message_id,user_message_id,role,status,request,head_sha,actor_id,attempt_count,last_error,upload_ids,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      turnId,
      conversationId,
      responseId,
      userMessageId,
      "assistant",
      "queued",
      request,
      input.headSha,
      input.actorId,
      0,
      "",
      JSON.stringify(input.uploadIds ?? []),
      now,
      now,
    );
    this.db.prepare(
      `INSERT INTO conversation_messages
         (id,conversation_id,role,content,status,turn_id,head_sha,upload_snapshot,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      userMessageId, conversationId, "user", request, "completed", null, input.headSha,
      attachmentSnapshot, now, now,
    );
    this.db.prepare(
      `INSERT INTO conversation_messages
         (id,conversation_id,role,content,status,turn_id,head_sha,upload_snapshot,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(responseId, conversationId, "assistant", "", "queued", turnId, input.headSha, "[]", now, now);
    this.db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(now, conversationId);
    return { conversationId, turnId };
  }

  private readConversationSummary(row: Record<string, unknown>): ConversationSummary {
    const lastTurnStatus = row.last_turn_status;
    if (lastTurnStatus !== null && lastTurnStatus !== undefined &&
      (typeof lastTurnStatus !== "string" || !isConversationTurnStatus(lastTurnStatus))) {
      throw new Error(`SQLite conversation turn status "${String(lastTurnStatus)}" is invalid`);
    }
    const mode = stringColumn(row, "mode");
    if (!isConversationMode(mode)) throw new Error(`SQLite conversation mode "${mode}" is invalid`);
    return {
      id: stringColumn(row, "id"),
      title: stringColumn(row, "title"),
      projectId: numberColumn(row, "project_id"),
      projectName: stringColumn(row, "project_name"),
      targetBranch: stringColumn(row, "target_branch"),
      mode,
      baseSha: stringColumn(row, "base_sha"),
      baseBranch: stringColumn(row, "base_branch"),
      createdAt: stringColumn(row, "created_at"),
      updatedAt: stringColumn(row, "updated_at"),
      turnCount: numberColumn(row, "turn_count"),
      lastTurnStatus: (lastTurnStatus ?? null) as ConversationSummary["lastTurnStatus"],
      archived: row.archived === 1 || row.archived === true,
      ownerUserId: stringColumn(row, "owner_user_id"),
    };
  }

  private readConversationMessage(row: Record<string, unknown>): ConversationMessage {
    const role = stringColumn(row, "role");
    const status = stringColumn(row, "status");
    if (role !== "user" && role !== "assistant") throw new Error(`SQLite conversation message role "${role}" is invalid`);
    if (!(["queued", "running", "completed", "failed"] as string[]).includes(status)) {
      throw new Error(`SQLite conversation message status "${status}" is invalid`);
    }
    const turnId = row.turn_id;
    if (turnId !== null && typeof turnId !== "string") throw new Error('SQLite column "turn_id" is not text or null');
    const turnStatus = row.turn_status;
    if (turnStatus !== null && turnStatus !== undefined && (typeof turnStatus !== "string" || !isConversationTurnStatus(turnStatus))) {
      throw new Error(`SQLite conversation turn status "${String(turnStatus)}" is invalid`);
    }
    const resolvedTurnStatus = turnStatus && isConversationTurnStatus(turnStatus) ? turnStatus : null;
    const start = typeof row.turn_created_at === "string" ? row.turn_created_at : "";
    const end = typeof row.turn_updated_at === "string" ? row.turn_updated_at : "";
    const durationMs = start && end && resolvedTurnStatus && terminalConversationTurn.has(resolvedTurnStatus)
      ? turnDurationMs(start, end, true)
      : null;
    const generationOutputTokens = row.generation_output_tokens === undefined ? 0 : numberColumn(row, "generation_output_tokens");
    const generationDurationMs = row.generation_duration_ms === undefined ? 0 : numberColumn(row, "generation_duration_ms");
    const tps = generationDurationMs > 0 && generationOutputTokens > 0
      ? generationOutputTokens * 1000 / generationDurationMs
      : null;
    let attachments: ConversationMessageAttachment[] = [];
    try {
      const parsed: unknown = JSON.parse(typeof row.upload_snapshot === "string" ? row.upload_snapshot : "[]");
      if (Array.isArray(parsed)) {
        attachments = parsed.flatMap((item): ConversationMessageAttachment[] => {
          if (!item || typeof item !== "object") return [];
          const row = item as Record<string, unknown>;
          return typeof row.id === "string" && typeof row.filename === "string" &&
            typeof row.mime === "string" && typeof row.sizeBytes === "number"
            ? [{ id: row.id, filename: row.filename, mime: row.mime, sizeBytes: row.sizeBytes }]
            : [];
        });
      }
    } catch {
      // 旧数据或损坏的 JSON 按无附件处理，不阻断对话读取。
    }
    const generationInputTokens = row.generation_input_tokens === undefined ? 0 : numberColumn(row, "generation_input_tokens");
    const cacheRead = typeof row.turn_cache_read_tokens === "number"
      ? numberColumn(row, "turn_cache_read_tokens")
      : 0;
    const cacheWrite = typeof row.turn_cache_write_tokens === "number"
      ? numberColumn(row, "turn_cache_write_tokens")
      : 0;
    // 供应商没报告任何缓存读写时不要显示 0%，避免把「不支持统计」误读成「没命中」。
    const cacheTokens = cacheRead + cacheWrite > 0
      ? { input: generationInputTokens, read: cacheRead, write: cacheWrite }
      : null;
    const cacheHitRate = cacheTokens
      ? Math.round(cacheRead / (generationInputTokens + cacheRead + cacheWrite) * 1000) / 10
      : null;
    return {
      id: stringColumn(row, "id"),
      role,
      kind: row.kind === "interjection" ? "interjection" : "message",
      content: stringColumn(row, "content"),
      status: status as ConversationMessage["status"],
      attachments,
      turnId,
      headSha: stringColumn(row, "head_sha"),
      createdAt: stringColumn(row, "created_at"),
      updatedAt: stringColumn(row, "updated_at"),
      turnStatus: (turnStatus ?? null) as ConversationMessage["turnStatus"],
      traceCount: row.trace_count === undefined ? 0 : numberColumn(row, "trace_count"),
      stepCount: row.step_count === undefined ? 0 : numberColumn(row, "step_count"),
      model: typeof row.turn_model === "string" ? row.turn_model : "",
      durationMs,
      tps,
      cacheHitRate,
      cacheTokens,
      toolCalls: [],
      process: typeof row.turn_process === "string" ? readConversationProcess(row.turn_process) : [],
      suggestions: typeof row.suggestions === "string" ? parseStoredSuggestions(row.suggestions) : [],
    };
  }

  /** 把一条工具轨迹行收窄为对话列表展示的摘要，参数按上限截断。 */
  private readConversationToolCall(row: Record<string, unknown>): ConversationToolCall {
    const status = stringColumn(row, "status");
    if (status !== "running" && status !== "succeeded" && status !== "failed") {
      throw new Error(`SQLite event trace status "${status}" is invalid`);
    }
    const duration = row.duration_ms;
    if (duration !== null && duration !== undefined && (typeof duration !== "number" || !Number.isSafeInteger(duration))) {
      throw new Error('SQLite column "duration_ms" is not a safe integer or null');
    }
    const input = row.trace_input;
    if (input !== null && input !== undefined && typeof input !== "string") {
      throw new Error('SQLite column "trace_input" is not text or null');
    }
    const output = row.trace_output;
    if (output !== null && output !== undefined && typeof output !== "string") {
      throw new Error('SQLite column "trace_output" is not text or null');
    }
    return {
      name: stringColumn(row, "name"),
      status,
      input: typeof input === "string" ? input.slice(0, maxConversationToolInputBytes) : null,
      output: typeof output === "string" ? output.slice(0, maxConversationToolOutputBytes) : null,
      durationMs: typeof duration === "number" ? duration : null,
    };
  }

  private readTurnTimeline(turnId: string): ConversationTurnTransition[] {
    return this.readStatusTransitions(turnId, "conversation_turn", isConversationTurnStatus);
  }

  /** 从审计日志读取某个资源的 `from->to` 状态迁移；非法记录直接抛错。 */
  private readStatusTransitions<S extends string>(
    resource: string,
    action: string,
    isStatus: (value: string) => value is S,
  ): StatusTransition<S>[] {
    return this.db
      .prepare("SELECT result, created_at FROM audit_events WHERE resource=? AND action=? ORDER BY id")
      .all(resource, action)
      .map((value) => {
        const row = value as Record<string, unknown>;
        const result = stringColumn(row, "result");
        const separator = result.indexOf("->");
        if (separator <= 0) throw new Error("SQLite status transition is malformed");
        const from = result.slice(0, separator);
        const to = result.slice(separator + 2);
        if (!isStatus(from) || !isStatus(to)) {
          throw new Error("SQLite status transition contains an invalid status");
        }
        return {
          from,
          to,
          at: stringColumn(row, "created_at"),
        } satisfies StatusTransition<S>;
      });
  }

  private readTrajectory(scope: TraceScope): TraceEntry[] {
    return this.db
      .prepare("SELECT * FROM conversation_trace WHERE turn_id=? AND sub_agent_run_id IS NULL ORDER BY started_at DESC,id DESC")
      .all(traceScopeId(scope))
      .map((value) => readTrace(value as Record<string, unknown>));
  }

  private readExecutionSteps(scope: TraceScope): ExecutionStep[] {
    return this.db
      .prepare("SELECT * FROM execution_steps WHERE turn_id=? ORDER BY started_at DESC,id DESC")
      .all(traceScopeId(scope))
      .map((value) => readExecutionStep(value as Record<string, unknown>));
  }

  /**
   * 读取指定轮次的工具调用证据，供新轮次注入「过去真实做过什么」。
   * 只读 kind='tool' 的少量字段并按时间升序，调用方再按有界上限格式化。
   */
  getToolEvidence(turnIds: readonly string[]): Array<{
    turnId: string;
    name: string;
    status: string;
    input: string | null;
    output: string | null;
    error: string | null;
  }> {
    const ids = [...new Set(turnIds.filter((id) => typeof id === "string" && id))];
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db.prepare(
      `SELECT turn_id, name, status, trace_input, trace_output, error_detail
       FROM conversation_trace
       WHERE kind='tool' AND sub_agent_run_id IS NULL AND turn_id IN (${placeholders})
       ORDER BY turn_id, started_at, id`,
    ).all(...ids) as Record<string, unknown>[];
    return rows.map((row) => ({
      turnId: stringColumn(row, "turn_id"),
      name: stringColumn(row, "name"),
      status: stringColumn(row, "status"),
      input: typeof row.trace_input === "string" ? row.trace_input : null,
      output: typeof row.trace_output === "string" ? row.trace_output : null,
      error: typeof row.error_detail === "string" ? row.error_detail : null,
    }));
  }

  getTraceEntries(scope: TraceScope, attempt: number): TraceEntry[] {
    if (!Number.isSafeInteger(attempt) || attempt <= 0) {
      throw new Error("trace query requires a positive attempt number");
    }
    // 父轮视图只看主轨迹；子代理事件由运行记录与 Trace 标签的子代理过滤单独展示。
    const runFilter = scope.subAgentRunId ? "AND sub_agent_run_id=?" : "AND sub_agent_run_id IS NULL";
    const params: Array<string | number> = [traceScopeId(scope), attempt];
    if (scope.subAgentRunId) params.push(scope.subAgentRunId);
    return this.db
      .prepare(`SELECT * FROM conversation_trace WHERE turn_id=? AND attempt=? ${runFilter} ORDER BY started_at,id`)
      .all(...params)
      .map((value) => readTrace(value as Record<string, unknown>));
  }

  pendingProjectIds(): Set<number> {
    const rows = this.db
      .prepare("SELECT DISTINCT project_id FROM conversations")
      .all() as { project_id: number }[];
    // 对话可以随后续提问重新访问任何历史仓库：这些项目的镜像不能被清理掉，
    // 否则每次重新提问都要重新克隆整座仓库。
    return new Set(rows.map((row) => row.project_id));
  }

  /** 记录一次存储清理的结果，供控制台查看历史。 */
  recordStorageCleanup(entry: Omit<StorageCleanupRecord, "id">): void {
    this.db.prepare(
      `INSERT INTO storage_cleanup_log
       (started_at, finished_at, source, applied, older_than_days, removed_workspaces, removed_mirrors, error)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      entry.startedAt,
      entry.finishedAt,
      entry.source.slice(0, 40),
      entry.applied ? 1 : 0,
      entry.olderThanDays,
      entry.removedWorkspaces,
      entry.removedMirrors,
      entry.error.slice(0, 8_000),
    );
  }

  /** 存储清理记录总数，供控制台分页。 */
  countStorageCleanups(): number {
    return numberColumn(this.db.prepare("SELECT COUNT(*) AS count FROM storage_cleanup_log").get() as Record<string, unknown>, "count");
  }

  /** 存储清理记录，最新在前；limit/offset 由调用方校验。 */
  listStorageCleanups(limit = 10, offset = 0): StorageCleanupRecord[] {
    const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 10;
    const safeOffset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    const rows = this.db.prepare("SELECT * FROM storage_cleanup_log ORDER BY started_at DESC,id DESC LIMIT ? OFFSET ?")
      .all(safeLimit, safeOffset) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: numberColumn(row, "id"),
      startedAt: stringColumn(row, "started_at"),
      finishedAt: stringColumn(row, "finished_at"),
      source: stringColumn(row, "source"),
      applied: numberColumn(row, "applied") === 1,
      olderThanDays: numberColumn(row, "older_than_days"),
      removedWorkspaces: numberColumn(row, "removed_workspaces"),
      removedMirrors: numberColumn(row, "removed_mirrors"),
      error: stringColumn(row, "error"),
    }));
  }

  /** 全部供应商（管理员视角），包括系统级与用户级。 */
  listModelProviders(): ModelProviderDetails[] {
    return this.collectModelProviders(
      this.db.prepare("SELECT * FROM model_providers ORDER BY created_at,id").all() as Record<string, unknown>[],
    );
  }

  /** 用户可见的供应商：系统级共享，外加该用户自己创建的。 */
  listModelProvidersForUser(userId: string): ModelProviderDetails[] {
    return this.collectModelProviders(
      this.db
        .prepare("SELECT * FROM model_providers WHERE owner_user_id='' OR owner_user_id=? ORDER BY created_at,id")
        .all(userId) as Record<string, unknown>[],
    );
  }

  private collectModelProviders(rows: Record<string, unknown>[]): ModelProviderDetails[] {
    const providers = rows.map((row) => this.readModelProvider(row));
    const models = (this.db.prepare("SELECT * FROM provider_models ORDER BY created_at,id").all() as Record<string, unknown>[])
      .map((row) => this.readProviderModel(row));
    return providers.map((provider) => ({
      ...provider,
      models: models.filter((model) => model.providerId === provider.id),
    }));
  }

  /** 传入 ownerUserId 时只允许读取系统级或该用户自己的供应商。 */
  getModelProvider(id: string, ownerUserId?: string): ModelProvider | undefined {
    const row = (
      ownerUserId === undefined
        ? this.db.prepare("SELECT * FROM model_providers WHERE id=?").get(id)
        : this.db.prepare("SELECT * FROM model_providers WHERE id=? AND (owner_user_id='' OR owner_user_id=?)").get(id, ownerUserId)
    ) as Record<string, unknown> | undefined;
    return row ? this.readModelProvider(row) : undefined;
  }

  createModelProvider(input: ModelProviderInput, ownerUserId = ""): ModelProvider {
    const now = new Date().toISOString();
    const id = randomUUID();
    this.db.prepare(
      "INSERT INTO model_providers (id,name,base_url,api_key,owner_user_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    ).run(id, input.name, input.baseUrl, input.apiKey, ownerUserId, now, now);
    return this.getModelProvider(id)!;
  }

  updateModelProvider(id: string, input: ModelProviderInput, ownerUserId?: string): ModelProvider | undefined {
    const existing = ownerUserId === undefined ? this.getModelProvider(id) : this.getModelProvider(id, ownerUserId);
    if (!existing || (ownerUserId !== undefined && existing.ownerUserId !== ownerUserId)) return undefined;
    const result = this.db.prepare(
      "UPDATE model_providers SET name=?,base_url=?,api_key=?,updated_at=? WHERE id=?",
    ).run(input.name, input.baseUrl, input.apiKey, new Date().toISOString(), id);
    return result.changes === 1 ? this.getModelProvider(id) : undefined;
  }

  deleteModelProvider(id: string, ownerUserId?: string): boolean {
    const existing = ownerUserId === undefined ? this.getModelProvider(id) : this.getModelProvider(id, ownerUserId);
    if (!existing || (ownerUserId !== undefined && existing.ownerUserId !== ownerUserId)) return false;
    return this.transaction(() => {
      const removed = this.db.prepare("DELETE FROM model_providers WHERE id=?").run(id).changes === 1;
      // 删除供应商会级联删除其模型；若删掉的是当前模型，提升剩余的第一个。
      if (removed) this.promoteFirstProviderModel();
      if (removed) this.db.prepare("DELETE FROM user_model_selections WHERE provider_id=?").run(id);
      return removed;
    });
  }

  getProviderModel(providerId: string, id: string): ProviderModel | undefined {
    const row = this.db
      .prepare("SELECT * FROM provider_models WHERE provider_id=? AND id=?")
      .get(providerId, id) as Record<string, unknown> | undefined;
    return row ? this.readProviderModel(row) : undefined;
  }

  createProviderModel(providerId: string, input: ProviderModelInput, ownerUserId?: string): ProviderModel | undefined {
    return this.transaction(() => {
      const provider = ownerUserId === undefined
        ? this.getModelProvider(providerId)
        : this.getModelProvider(providerId, ownerUserId);
      if (!provider || (ownerUserId !== undefined && provider.ownerUserId !== ownerUserId)) return undefined;
      const now = new Date().toISOString();
      const id = randomUUID();
      const first = ownerUserId === undefined &&
        (this.db.prepare("SELECT COUNT(*) AS count FROM provider_models").get() as { count: number }).count === 0;
      this.db.prepare(
        `INSERT INTO provider_models (id,provider_id,name,context_window,max_output_tokens,supports_vision,active,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      ).run(
        id, providerId, input.name, input.contextWindow, input.maxOutputTokens,
        input.supportsVision ? 1 : 0, first ? 1 : 0, now, now,
      );
      return this.getProviderModel(providerId, id);
    });
  }

  updateProviderModel(providerId: string, id: string, input: ProviderModelInput, ownerUserId?: string): ProviderModel | undefined {
    const provider = ownerUserId === undefined ? this.getModelProvider(providerId) : this.getModelProvider(providerId, ownerUserId);
    if (!provider || (ownerUserId !== undefined && provider.ownerUserId !== ownerUserId)) return undefined;
    const result = this.db.prepare(
      "UPDATE provider_models SET name=?,context_window=?,max_output_tokens=?,supports_vision=?,updated_at=? WHERE provider_id=? AND id=?",
    ).run(
      input.name, input.contextWindow, input.maxOutputTokens,
      input.supportsVision ? 1 : 0, new Date().toISOString(), providerId, id,
    );
    return result.changes === 1 ? this.getProviderModel(providerId, id) : undefined;
  }

  deleteProviderModel(providerId: string, id: string, ownerUserId?: string): boolean {
    const provider = ownerUserId === undefined ? this.getModelProvider(providerId) : this.getModelProvider(providerId, ownerUserId);
    if (!provider || (ownerUserId !== undefined && provider.ownerUserId !== ownerUserId)) return false;
    return this.transaction(() => {
      const removed = this.db
        .prepare("DELETE FROM provider_models WHERE provider_id=? AND id=?")
        .run(providerId, id).changes === 1;
      if (removed) this.promoteFirstProviderModel();
      if (removed) this.db.prepare("DELETE FROM user_model_selections WHERE model_id=?").run(id);
      return removed;
    });
  }

  activateProviderModel(providerId: string, id: string): ProviderModel | undefined {
    if (!this.getProviderModel(providerId, id)) return undefined;
    this.transaction(() => {
      this.db.prepare("UPDATE provider_models SET active=0 WHERE active=1").run();
      this.db.prepare("UPDATE provider_models SET active=1,updated_at=? WHERE id=?").run(new Date().toISOString(), id);
    });
    return this.getProviderModel(providerId, id);
  }

  /** 当前使用的模型及其供应商；没有模型时返回空。 */
  getActiveModel(): ActiveModel | undefined {
    const row = this.db.prepare("SELECT * FROM provider_models WHERE active=1 LIMIT 1").get() as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const model = this.readProviderModel(row);
    const provider = this.getModelProvider(model.providerId);
    return provider ? { provider, model } : undefined;
  }

  /** 用户自己选择的模型记录。 */
  getUserModelSelection(userId: string): UserModelSelection | undefined {
    const row = this.db.prepare("SELECT * FROM user_model_selections WHERE user_id=?").get(userId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      userId: stringColumn(row, "user_id"),
      providerId: stringColumn(row, "provider_id"),
      modelId: stringColumn(row, "model_id"),
      updatedAt: stringColumn(row, "updated_at"),
    };
  }

  /** 设置用户选择的模型；return false 表示供应商或模型不存在/无权访问。 */
  setUserModelSelection(userId: string, providerId: string, modelId: string): boolean {
    const provider = this.getModelProvider(providerId, userId);
    if (!provider || !this.getProviderModel(providerId, modelId)) return false;
    this.db.prepare(
      `INSERT INTO user_model_selections (user_id,provider_id,model_id,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET provider_id=excluded.provider_id,model_id=excluded.model_id,updated_at=excluded.updated_at`,
    ).run(userId, providerId, modelId, new Date().toISOString());
    return true;
  }

  /** 读取会话的任务清单；步骤状态做边界校验。 */
  getConversationPlan(conversationId: string): ConversationPlan | undefined {
    const row = this.db.prepare(
      "SELECT steps, updated_at FROM conversation_plans WHERE conversation_id=?",
    ).get(conversationId) as { steps: string; updated_at: string } | undefined;
    if (!row) return undefined;
    try {
      const parsed: unknown = JSON.parse(row.steps);
      if (!Array.isArray(parsed)) return undefined;
      const valid: PlanStepStatus[] = ["pending", "in_progress", "completed"];
      const steps = parsed.flatMap((item): Array<{ text: string; status: PlanStepStatus }> => {
        if (!item || typeof item !== "object") return [];
        const record = item as Record<string, unknown>;
        if (typeof record.text !== "string" || !record.text.trim()) return [];
        const status = valid.includes(record.status as PlanStepStatus) ? record.status as PlanStepStatus : "pending";
        return [{ text: record.text.slice(0, 160), status }];
      });
      if (steps.length === 0) return undefined;
      return { steps, updatedAt: stringColumn(row, "updated_at") };
    } catch {
      return undefined;
    }
  }

  /** 覆盖写入会话的任务清单；空清单表示清除。 */
  saveConversationPlan(conversationId: string, steps: readonly { text: string; status: PlanStepStatus }[]): void {
    if (steps.length === 0) {
      this.db.prepare("DELETE FROM conversation_plans WHERE conversation_id=?").run(conversationId);
      return;
    }
    this.db.prepare(
      `INSERT INTO conversation_plans (conversation_id,steps,updated_at) VALUES (?,?,?)
       ON CONFLICT(conversation_id) DO UPDATE SET steps=excluded.steps, updated_at=excluded.updated_at`,
    ).run(conversationId, JSON.stringify(steps), new Date().toISOString());
  }

  /** 读取会话的验收条件（可测试的完成标准）。 */
  getConversationGoal(conversationId: string): string[] {
    const row = this.db.prepare(
      "SELECT criteria FROM conversation_goals WHERE conversation_id=?",
    ).get(conversationId) as { criteria: string } | undefined;
    if (!row) return [];
    try {
      const parsed: unknown = JSON.parse(row.criteria);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is string =>
        typeof item === "string" && item.trim().length > 0,
      ).map((item) => item.slice(0, 300)).slice(0, 8);
    } catch {
      return [];
    }
  }

  /** 读取任务级续跑状态；没有验收条件时返回 undefined。 */
  getContinuationState(conversationId: string): ConversationContinuationState | undefined {
    const row = this.db.prepare(
      `SELECT criteria,continuation_rounds,continuation_tokens,continuation_status,continuation_reason
       FROM conversation_goals WHERE conversation_id=?`,
    ).get(conversationId) as {
      criteria: string;
      continuation_rounds: number;
      continuation_tokens: number;
      continuation_status: string;
      continuation_reason: string;
    } | undefined;
    if (!row) return undefined;
    const status = row.continuation_status === "completed" || row.continuation_status === "stopped"
      ? row.continuation_status
      : "active";
    return {
      criteria: this.parseGoalCriteria(row.criteria),
      rounds: Number(row.continuation_rounds) || 0,
      tokens: Number(row.continuation_tokens) || 0,
      status,
      reason: row.continuation_reason || "",
    };
  }

  /** 更新续跑状态；只更新传入字段。 */
  updateContinuationState(
    conversationId: string,
    patch: Partial<Pick<ConversationContinuationState, "rounds" | "tokens" | "status" | "reason">>,
  ): void {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    if (patch.rounds !== undefined) { fields.push("continuation_rounds=?"); values.push(Math.max(0, patch.rounds)); }
    if (patch.tokens !== undefined) { fields.push("continuation_tokens=?"); values.push(Math.max(0, patch.tokens)); }
    if (patch.status !== undefined) { fields.push("continuation_status=?"); values.push(patch.status); }
    if (patch.reason !== undefined) { fields.push("continuation_reason=?"); values.push(patch.reason.slice(0, 500)); }
    if (fields.length === 0) return;
    fields.push("updated_at=?");
    values.push(new Date().toISOString(), conversationId);
    this.db.prepare(
      `UPDATE conversation_goals SET ${fields.join(",")} WHERE conversation_id=?`,
    ).run(...values);
  }

  private parseGoalCriteria(raw: string): string[] {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is string =>
        typeof item === "string" && item.trim().length > 0,
      ).map((item) => item.slice(0, 300)).slice(0, 8);
    } catch {
      return [];
    }
  }

  /** 覆盖写入验收条件；空数组表示清除。 */
  saveConversationGoal(conversationId: string, criteria: readonly string[]): void {
    const clean = criteria.map((item) => item.trim().slice(0, 300)).filter(Boolean).slice(0, 8);
    if (clean.length === 0) {
      this.db.prepare("DELETE FROM conversation_goals WHERE conversation_id=?").run(conversationId);
      return;
    }
    this.db.prepare(
      `INSERT INTO conversation_goals (conversation_id,criteria,updated_at) VALUES (?,?,?)
       ON CONFLICT(conversation_id) DO UPDATE SET criteria=excluded.criteria, updated_at=excluded.updated_at`,
    ).run(conversationId, JSON.stringify(clean), new Date().toISOString());
  }

  /** 记录一次 push 后状态推进失败，供后续轮次补偿重试。 */
  savePushCompensation(context: { conversationId: string; projectId: number; sha: string; branch: string }): void {
    this.db.prepare(
      `INSERT INTO conversation_push_compensations (conversation_id,project_id,sha,branch,attempts,created_at)
       VALUES (?,?,?,?,0,?)`,
    ).run(context.conversationId, context.projectId, context.sha, context.branch, new Date().toISOString());
  }

  listPushCompensations(): Array<{ id: number; conversationId: string; projectId: number; sha: string; branch: string; attempts: number }> {
    const rows = this.db.prepare(
      "SELECT id,conversation_id,project_id,sha,branch,attempts FROM conversation_push_compensations ORDER BY id ASC",
    ).all() as Array<{ id: number; conversation_id: string; project_id: number; sha: string; branch: string; attempts: number }>;
    return rows.map((row) => ({
      id: row.id, conversationId: row.conversation_id, projectId: row.project_id,
      sha: row.sha, branch: row.branch, attempts: row.attempts,
    }));
  }

  deletePushCompensation(id: number): void {
    this.db.prepare("DELETE FROM conversation_push_compensations WHERE id=?").run(id);
  }

  markPushCompensationAttempt(id: number): void {
    this.db.prepare("UPDATE conversation_push_compensations SET attempts=attempts+1 WHERE id=?").run(id);
  }

  /** 用户选择的思考等级；未选择时返回 undefined，由调用方回退到默认。 */
  getUserThinkingLevel(userId: string): ThinkingLevel | undefined {
    const row = this.db.prepare(
      "SELECT thinking_level FROM user_thinking_levels WHERE user_id=?",
    ).get(userId) as { thinking_level: string } | undefined;
    const value = row?.thinking_level;
    return isThinkingLevel(value) ? value : undefined;
  }

  /** 设置用户思考等级；非法取值返回 false。 */
  setUserThinkingLevel(userId: string, level: ThinkingLevel): boolean {
    if (!userId || !isThinkingLevel(level)) return false;
    this.db.prepare(
      `INSERT INTO user_thinking_levels (user_id,thinking_level,updated_at) VALUES (?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET thinking_level=excluded.thinking_level, updated_at=excluded.updated_at`,
    ).run(userId, level, new Date().toISOString());
    return true;
  }

  /** 用户当前生效的模型：优先用户选择，否则回退到系统当前模型。 */
  getActiveModelForUser(userId: string): ActiveModel | undefined {
    const selection = this.getUserModelSelection(userId);
    if (!selection) return this.getActiveModel();
    const provider = this.getModelProvider(selection.providerId, userId);
    const model = provider ? this.getProviderModel(selection.providerId, selection.modelId) : undefined;
    return provider && model ? { provider, model } : this.getActiveModel();
  }

  /**
   * 升级兼容：把旧版写在运行时设置里的模型连接参数迁移为供应商 + 模型，
   * 避免升级后已保存的 Base URL 与 API Key 失效。Server 启动时调用，
   * 用写事务把「检查 + 插入」锁在一起，先到者生效，后者直接跳过。
   */
  migrateLegacyModelSettings(
    fallback: { contextWindow: number; maxOutputTokens: number },
    actorId: number,
  ): ActiveModel | undefined {
    return this.transaction(() => {
      const existing = this.db.prepare("SELECT COUNT(*) AS count FROM provider_models").get() as { count: number };
      if (existing.count > 0) return undefined;
      const rows = this.db
        .prepare(
          "SELECT key,value FROM runtime_settings WHERE key IN ('model','model_base_url','model_api_key','context_window','max_output_tokens')",
        )
        .all() as { key: string; value: string }[];
      const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
      const name = values.model?.trim() ?? "";
      const baseUrl = values.model_base_url?.trim() ?? "";
      if (!name || !baseUrl) return undefined;
      const positive = (value: string | undefined, fallbackValue: number) => {
        const parsed = Number(value);
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallbackValue;
      };
      const now = new Date().toISOString();
      const providerId = randomUUID();
      const modelId = randomUUID();
      this.db
        .prepare("INSERT INTO model_providers (id,name,base_url,api_key,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run(providerId, providerName(baseUrl), baseUrl, values.model_api_key ?? "", now, now);
      this.db
        .prepare(
          `INSERT INTO provider_models (id,provider_id,name,context_window,max_output_tokens,active,created_at,updated_at)
           VALUES (?,?,?,?,?,1,?,?)`,
        )
        .run(
          modelId,
          providerId,
          name,
          positive(values.context_window, fallback.contextWindow),
          positive(values.max_output_tokens, fallback.maxOutputTokens),
          now,
          now,
        );
      // 迁移后清掉旧键：模型目录成为唯一来源，避免两处配置互相矛盾。
      this.db
        .prepare(
          "DELETE FROM runtime_settings WHERE key IN ('model','model_base_url','model_api_key','context_window','max_output_tokens')",
        )
        .run();
      this.insertAudit(actorId, "model_provider", providerId, "migrated", now);
      return this.getActiveModel();
    }, true);
  }

  /** 删除或停用模型后保证仍有一个使用中的模型；没有任何模型时保持为空。 */
  private promoteFirstProviderModel(): void {
    const active = this.db.prepare("SELECT id FROM provider_models WHERE active=1 LIMIT 1").get();
    if (active) return;
    this.db.prepare(
      "UPDATE provider_models SET active=1,updated_at=? WHERE id=(SELECT id FROM provider_models ORDER BY created_at,id LIMIT 1)",
    ).run(new Date().toISOString());
  }

  /** 旧版 `model_profiles` 表（供应商与模型混在一起）拆分为供应商与模型两张表。 */
  private migrateLegacyModelProfiles(): void {
    const tables = new Set(
      (this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
        .map((row) => row.name),
    );
    if (!tables.has("model_profiles")) return;
    this.transaction(() => {
      const total = (this.db.prepare("SELECT COUNT(*) AS count FROM provider_models").get() as { count: number }).count;
      if (total === 0) {
        const rows = this.db.prepare("SELECT * FROM model_profiles ORDER BY created_at,id").all() as Record<string, unknown>[];
        const providers = new Map<string, { id: string; name: string; baseUrl: string; apiKey: string; createdAt: string; updatedAt: string }>();
        for (const row of rows) {
          const baseUrl = stringColumn(row, "base_url");
          const apiKey = stringColumn(row, "api_key");
          const key = `${baseUrl}\u0000${apiKey}`;
          let provider = providers.get(key);
          if (!provider) {
            provider = {
              id: randomUUID(),
              name: providerName(baseUrl),
              baseUrl,
              apiKey,
              createdAt: stringColumn(row, "created_at"),
              updatedAt: stringColumn(row, "updated_at"),
            };
            providers.set(key, provider);
            this.db
              .prepare("INSERT INTO model_providers (id,name,base_url,api_key,created_at,updated_at) VALUES (?,?,?,?,?,?)")
              .run(provider.id, provider.name, provider.baseUrl, provider.apiKey, provider.createdAt, provider.updatedAt);
          }
          this.db
            .prepare(
              `INSERT INTO provider_models (id,provider_id,name,context_window,max_output_tokens,active,created_at,updated_at)
               VALUES (?,?,?,?,?,?,?,?)`,
            )
            .run(
              randomUUID(),
              provider.id,
              stringColumn(row, "name"),
              numberColumn(row, "context_window"),
              numberColumn(row, "max_output_tokens"),
              numberColumn(row, "active") === 1 ? 1 : 0,
              stringColumn(row, "created_at"),
              stringColumn(row, "updated_at"),
            );
        }
        this.promoteFirstProviderModel();
      }
      this.db.exec("DROP TABLE model_profiles");
    }, true);
  }

  private readModelProvider(row: Record<string, unknown>): ModelProvider {
    return {
      id: stringColumn(row, "id"),
      name: stringColumn(row, "name"),
      baseUrl: stringColumn(row, "base_url"),
      apiKey: stringColumn(row, "api_key"),
      ownerUserId: stringColumn(row, "owner_user_id"),
      createdAt: stringColumn(row, "created_at"),
      updatedAt: stringColumn(row, "updated_at"),
    };
  }

  private readProviderModel(row: Record<string, unknown>): ProviderModel {
    return {
      id: stringColumn(row, "id"),
      providerId: stringColumn(row, "provider_id"),
      name: stringColumn(row, "name"),
      contextWindow: numberColumn(row, "context_window"),
      maxOutputTokens: numberColumn(row, "max_output_tokens"),
      supportsVision: numberColumn(row, "supports_vision") === 1,
      active: numberColumn(row, "active") === 1,
      createdAt: stringColumn(row, "created_at"),
      updatedAt: stringColumn(row, "updated_at"),
    };
  }

  /** 仍有排队或运行中轮次的对话 ID，用于保护其常驻工作区不被清理。 */
  activeConversationIds(): Set<string> {
    const rows = this.db
      .prepare("SELECT DISTINCT conversation_id FROM conversation_turns WHERE status IN ('queued','running')")
      .all() as { conversation_id: string }[];
    return new Set(rows.map((row) => row.conversation_id));
  }

  /** 读取管理员保存的执行环境配置；无行返回 undefined（用配置文件初始值）。 */
  getExecutionConfig(): { value: string; updatedAt: string; updatedBy: string } | undefined {
    const row = this.db.prepare(
      "SELECT value, updated_at, updated_by FROM execution_config WHERE id=1",
    ).get() as { value: string; updated_at: string; updated_by: string } | undefined;
    return row
      ? { value: row.value, updatedAt: stringColumn(row, "updated_at"), updatedBy: stringColumn(row, "updated_by") }
      : undefined;
  }

  /** 覆盖写入执行环境配置（JSON 字符串）。 */
  saveExecutionConfig(value: string, updatedBy: string): void {
    if (!value) return;
    this.db.prepare(
      `INSERT INTO execution_config (id,value,updated_at,updated_by) VALUES (1,?,?,?)
       ON CONFLICT(id) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
    ).run(value, new Date().toISOString(), updatedBy);
  }

  /** 删除执行环境配置覆盖，回退到配置文件初始值。 */
  clearExecutionConfig(): void {
    this.db.prepare("DELETE FROM execution_config WHERE id=1").run();
  }

  /** 记录一次命令执行审计：resource 带会话/轮次，result 带后端/退出码；命令前缀已脱敏限长。 */
  insertExecutionAudit(
    actorId: number,
    conversationId: string,
    turnId: string,
    commandPreview: string,
    backend: string,
    exitCode: number | null,
    at?: string,
  ): void {
    this.insertAudit(
      actorId,
      "command_execution",
      `${conversationId}:${turnId}`,
      `${backend}:${exitCode ?? "aborted"}:${commandPreview}`,
      at,
    );
  }

  /** 记录一次会话附件变更：resource 带会话/附件，result 为 created/deleted/rejected。 */
  insertUploadAudit(actorId: number, conversationId: string, uploadId: string, result: string): void {
    this.insertAudit(actorId, "conversation_upload", `${conversationId}:${uploadId}`, result);
  }

  /** 记录一次会话工作区超限警告：resource 带会话/轮次，result 带实际字节/上限/是否截断。 */
  insertWorkspaceSizeAudit(
    actorId: number,
    conversationId: string,
    turnId: string,
    bytes: number,
    limitBytes: number,
    truncated: boolean,
    at?: string,
  ): void {
    this.insertAudit(
      actorId,
      "workspace_size_warning",
      `${conversationId}:${turnId}`,
      `${bytes}:${limitBytes}:${truncated ? "truncated" : "exact"}`,
      at,
    );
  }

  private insertAudit(actorId: number, action: string, resource: string, result: string, at?: string): void {
    this.db
      .prepare("INSERT INTO audit_events(actor_id,action,resource,result,created_at) VALUES (?,?,?,?,?)")
      .run(actorId, action, resource, result, at ?? new Date().toISOString());
  }

  private transaction<T>(callback: () => T, immediate = false): T {
    this.db.exec(immediate ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "SQLite transaction failed and rollback also failed",
          { cause: rollbackError },
        );
      }
      throw error;
    }
  }

  /** 旧库把对话轨迹存在 `event_trace`（或更早的 `job_trace`），迁移到独立的对话轨迹表。 */
  private migrateLegacyTraceTable(): void {
    const legacy = (this.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('event_trace','job_trace') LIMIT 1")
      .get() as { name: string } | undefined)?.name;
    if (!legacy) return;
    const sourceColumns = new Set(
      (this.db.prepare(`PRAGMA table_info(${legacy})`).all() as { name: string }[]).map((column) => column.name),
    );
    const targetColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_trace)").all() as { name: string }[]).map((column) => column.name),
    );
    const shared = [...sourceColumns].filter((name) => targetColumns.has(name));
    if (shared.includes("turn_id")) {
      const names = shared.join(",");
      this.db.exec(
        `INSERT INTO conversation_trace (${names}) SELECT ${names} FROM ${legacy} WHERE turn_id IS NOT NULL`,
      );
    }
    this.db.exec(`DROP TABLE ${legacy}`);
  }

  /** 旧版反馈表带会话外键，无法保存不绑定会话的反馈；一次性重建为无外键表。 */
  private migrateFeedbackTable(): void {
    const marker = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:unbound-feedback'")
      .get() as { value: string } | undefined;
    if (marker) return;
    const foreignKeys = this.db.prepare("PRAGMA foreign_key_list(conversation_feedback)").all() as Array<{
      table: string;
      from: string;
    }>;
    if (foreignKeys.some((key) => key.table === "conversations" && key.from === "conversation_id")) {
      this.db.exec(`
        DROP INDEX IF EXISTS conversation_feedback_order_idx;
        DROP INDEX IF EXISTS conversation_feedback_status_idx;
        CREATE TABLE conversation_feedback_rebuilt (
          id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL DEFAULT '',
          turn_id TEXT NOT NULL DEFAULT '', user_id TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO conversation_feedback_rebuilt
          (id,conversation_id,turn_id,user_id,username,content,status,note,created_at,updated_at)
          SELECT id,conversation_id,turn_id,user_id,username,content,status,note,created_at,updated_at FROM conversation_feedback;
        DROP TABLE conversation_feedback;
        ALTER TABLE conversation_feedback_rebuilt RENAME TO conversation_feedback;
        CREATE INDEX conversation_feedback_order_idx ON conversation_feedback(created_at DESC,id DESC);
        CREATE INDEX conversation_feedback_status_idx ON conversation_feedback(status,created_at DESC,id DESC);
      `);
    }
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
      .run("schema:unbound-feedback", now, now, "migration");
  }

  private migrate(): void {
    this.migrateLegacyConversationSchema();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, gitlab_user_id INTEGER NOT NULL UNIQUE,
        username TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', avatar_url TEXT NOT NULL DEFAULT '',
        access_token TEXT NOT NULL DEFAULT '', refresh_token TEXT NOT NULL DEFAULT '',
        token_expires_at INTEGER NOT NULL DEFAULT 0, is_admin INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0, last_login_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_sessions (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS user_sessions_expiry_idx ON user_sessions(expires_at);
      -- 执行环境配置（管理员专属）：整段 JSON；无行时用配置文件初始值。
      CREATE TABLE IF NOT EXISTS execution_config (
        id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, project_id INTEGER NOT NULL, project_name TEXT NOT NULL,
        target_branch TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'gitlab',
        -- 与远端同步到的基线：本地提交未发布时不变，publish 成功后前进。
        base_sha TEXT NOT NULL DEFAULT '',
        base_branch TEXT NOT NULL DEFAULT '',
        owner_user_id TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '', summary_message_id TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS conversations_updated_idx ON conversations(updated_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS conversation_turns (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        message_id TEXT, user_message_id TEXT, role TEXT NOT NULL DEFAULT 'assistant',
        status TEXT NOT NULL, request TEXT NOT NULL DEFAULT '', head_sha TEXT NOT NULL DEFAULT '',
        actor_id INTEGER NOT NULL DEFAULT 0, attempt_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '', process TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
        cache_read_tokens INTEGER NOT NULL DEFAULT 0, cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        upload_ids TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_turns_order_idx ON conversation_turns(conversation_id,created_at,id);
      CREATE INDEX IF NOT EXISTS conversation_turns_queue_idx ON conversation_turns(status,created_at,id);
      CREATE TABLE IF NOT EXISTS conversation_messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'message', content TEXT NOT NULL, status TEXT NOT NULL, turn_id TEXT,
        head_sha TEXT NOT NULL, upload_snapshot TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_messages_order_idx ON conversation_messages(conversation_id,created_at,id);
      CREATE TABLE IF NOT EXISTS conversation_followups (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        content TEXT NOT NULL, position INTEGER NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_followups_order_idx ON conversation_followups(conversation_id,position);
      CREATE TABLE IF NOT EXISTS draft_uploads (
        id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL, storage_path TEXT NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS draft_uploads_owner_idx ON draft_uploads(owner_user_id,created_at);
      CREATE TABLE IF NOT EXISTS conversation_uploads (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        owner_user_id TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL, storage_path TEXT NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_uploads_order_idx ON conversation_uploads(conversation_id,created_at);
      -- 用户反馈固定记录提交时的会话与轮次；空会话 ID 表示不绑定会话的全局反馈。
      -- 不用外键：全局反馈没有会话可引用；会话删除/裁剪由显式 DELETE 清理。
      CREATE TABLE IF NOT EXISTS conversation_feedback (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL DEFAULT '',
        turn_id TEXT NOT NULL DEFAULT '', user_id TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS conversation_feedback_order_idx ON conversation_feedback(created_at DESC,id DESC);
      CREATE INDEX IF NOT EXISTS conversation_feedback_status_idx ON conversation_feedback(status,created_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL, kind TEXT NOT NULL, cron TEXT NOT NULL DEFAULT '',
        timezone TEXT NOT NULL DEFAULT 'UTC', run_at TEXT NOT NULL DEFAULT '',
        next_run_at TEXT NOT NULL, status TEXT NOT NULL,
        expires_at TEXT NOT NULL DEFAULT '', last_run_at TEXT NOT NULL DEFAULT '',
        last_status TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS scheduled_tasks_due_idx ON scheduled_tasks(status,next_run_at);
      CREATE INDEX IF NOT EXISTS scheduled_tasks_owner_idx ON scheduled_tasks(owner_user_id,created_at);
      CREATE TABLE IF NOT EXISTS scheduled_task_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL,
        started_at TEXT NOT NULL, finished_at TEXT NOT NULL, status TEXT NOT NULL,
        turn_id TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS scheduled_task_runs_order_idx ON scheduled_task_runs(task_id,started_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS storage_cleanup_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL, finished_at TEXT NOT NULL, source TEXT NOT NULL,
        applied INTEGER NOT NULL, older_than_days INTEGER NOT NULL,
        removed_workspaces INTEGER NOT NULL DEFAULT 0, removed_mirrors INTEGER NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS storage_cleanup_log_order_idx ON storage_cleanup_log(started_at DESC,id DESC);
      CREATE TABLE IF NOT EXISTS model_providers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, base_url TEXT NOT NULL,
        api_key TEXT NOT NULL DEFAULT '', owner_user_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_model_selections (
        user_id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, model_id TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS user_thinking_levels (
        user_id TEXT PRIMARY KEY, thinking_level TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_plans (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        steps TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_goals (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        criteria TEXT NOT NULL, updated_at TEXT NOT NULL,
        continuation_rounds INTEGER NOT NULL DEFAULT 0,
        continuation_tokens INTEGER NOT NULL DEFAULT 0,
        continuation_status TEXT NOT NULL DEFAULT 'active',
        continuation_reason TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS conversation_push_compensations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL, project_id INTEGER NOT NULL,
        sha TEXT NOT NULL, branch TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_acp_state (
        conversation_id TEXT PRIMARY KEY, state TEXT NOT NULL, content_store TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '', context_window INTEGER NOT NULL DEFAULT 0,
        report TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS provider_models (
        id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
        name TEXT NOT NULL, context_window INTEGER NOT NULL, max_output_tokens INTEGER NOT NULL,
        supports_vision INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS provider_models_provider_idx ON provider_models(provider_id,created_at,id);
      CREATE TABLE IF NOT EXISTS runtime_settings (
        key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER NOT NULL, action TEXT NOT NULL,
        resource TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_trace (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_id TEXT REFERENCES conversation_turns(id) ON DELETE CASCADE,
        attempt INTEGER NOT NULL, round INTEGER, kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
        started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER, model TEXT,
        input_tokens INTEGER, output_tokens INTEGER, trace_input TEXT, trace_output TEXT, trace_schema TEXT,
        raw_content TEXT, error_detail TEXT, request_started_at TEXT, response_headers_ms INTEGER,
        sub_agent_run_id TEXT
      );
      CREATE TABLE IF NOT EXISTS execution_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        turn_id TEXT REFERENCES conversation_turns(id) ON DELETE CASCADE,
        attempt INTEGER NOT NULL, step TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
        duration_ms INTEGER, input_json TEXT, output_json TEXT, error_detail TEXT
      );
      CREATE INDEX IF NOT EXISTS execution_steps_turn_started_idx ON execution_steps(turn_id,started_at,id);
      CREATE INDEX IF NOT EXISTS conversation_trace_turn_started_idx ON conversation_trace(turn_id,started_at,id);
      -- 子代理运行记录：与父轨迹同库但独立，供刷新后恢复卡片与审计查询。
      CREATE TABLE IF NOT EXISTS conversation_subagent_runs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL REFERENCES conversation_turns(id) ON DELETE CASCADE,
        name TEXT NOT NULL, status TEXT NOT NULL, task TEXT NOT NULL,
        result TEXT, error TEXT, steps TEXT NOT NULL DEFAULT '[]',
        started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER,
        notified INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS subagent_runs_turn_started_idx ON conversation_subagent_runs(turn_id,started_at,id);
      CREATE INDEX IF NOT EXISTS subagent_runs_conversation_idx ON conversation_subagent_runs(conversation_id,started_at DESC,id DESC);
      -- 管理员自定义的子代理定义；只能缩小内置工具集，不存仓库内定义。
      -- 子代理会话条目：resume 时恢复同一上下文，不与父会话的会话表混用。
      CREATE TABLE IF NOT EXISTS subagent_sessions (
        run_id TEXT PRIMARY KEY, entries TEXT NOT NULL, head_sha TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS subagent_definitions (
        name TEXT PRIMARY KEY, description TEXT NOT NULL, system_prompt TEXT NOT NULL,
        allowed_tools TEXT NOT NULL, writable INTEGER NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS model_token_usage (
        day TEXT PRIMARY KEY, used_tokens INTEGER NOT NULL DEFAULT 0, reserved_tokens INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS model_cost_usage (
        day TEXT PRIMARY KEY, used_usd REAL NOT NULL DEFAULT 0, reserved_usd REAL NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS model_call_metrics (
        task_type TEXT NOT NULL, outcome TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(task_type,outcome)
      );
      CREATE TABLE IF NOT EXISTS context_metrics (
        key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS conversation_context_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        turn_id TEXT REFERENCES conversation_turns(id) ON DELETE CASCADE,
        request_seq INTEGER NOT NULL, created_at TEXT NOT NULL,
        context_window INTEGER NOT NULL, reserved_output INTEGER NOT NULL,
        threshold INTEGER, estimated_tokens INTEGER NOT NULL,
        breakdown TEXT NOT NULL, counts TEXT NOT NULL, items TEXT NOT NULL, truncated INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS context_snapshots_conversation_idx ON conversation_context_snapshots(conversation_id,request_seq,id);
      -- 完整 Pi 会话条目（含 tool_use/tool_result），跨轮恢复真实会话而不是只注入文本历史。
      CREATE TABLE IF NOT EXISTS conversation_sessions (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        entries TEXT NOT NULL, updated_at TEXT NOT NULL,
        tool_fingerprint TEXT, tool_names TEXT,
        /** 写入这些条目时轮次固定的分支头；基线变化后旧工具结果不可当当前观察。 */
        head_sha TEXT
      );
    `);
    // 旧版「模型列表」把供应商与模型混在一张表，升级时拆成供应商 + 模型。
    this.migrateConversationSessionHeadSha();
    this.migrateConversationGoalContinuation();
    this.migrateLegacyModelProfiles();
    this.migrateLegacyTraceTable();
    this.migrateFeedbackTable();
    const traceColumns = this.db.prepare("PRAGMA table_info(conversation_trace)").all() as { name: string }[];
    const existingTraceColumns = new Set(traceColumns.map((column) => column.name));
    const traceAdditions: Record<string, string> = {
      round: "INTEGER",
      trace_input: "TEXT",
      trace_output: "TEXT",
      trace_schema: "TEXT",
      raw_content: "TEXT",
      error_detail: "TEXT",
      first_token_ms: "INTEGER",
      generation_duration_ms: "INTEGER",
      request_started_at: "TEXT",
      response_headers_ms: "INTEGER",
      turn_id: "TEXT",
      sub_agent_run_id: "TEXT",
    };
    for (const [name, definition] of Object.entries(traceAdditions)) {
      if (!existingTraceColumns.has(name)) this.db.exec(`ALTER TABLE conversation_trace ADD COLUMN ${name} ${definition}`);
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS conversation_trace_subagent_idx ON conversation_trace(sub_agent_run_id)");
    const subagentRunColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_subagent_runs)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!subagentRunColumns.has("notified")) {
      this.db.exec("ALTER TABLE conversation_subagent_runs ADD COLUMN notified INTEGER NOT NULL DEFAULT 0");
    }
    const stepColumns = new Set(
      (this.db.prepare("PRAGMA table_info(execution_steps)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!stepColumns.has("turn_id")) this.db.exec("ALTER TABLE execution_steps ADD COLUMN turn_id TEXT");
    // 会话记录工具集指纹，代码升级导致工具变化时触发 session 重建。
    const sessionColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_sessions)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!sessionColumns.has("tool_fingerprint")) this.db.exec("ALTER TABLE conversation_sessions ADD COLUMN tool_fingerprint TEXT");
    if (!sessionColumns.has("tool_names")) this.db.exec("ALTER TABLE conversation_sessions ADD COLUMN tool_names TEXT");
    // ACP 压缩状态绑定模型与窗口；配置变化时按指纹失效，避免复用错误的 ref 与阈值。
    const acpStateColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_acp_state)").all() as { name: string }[]).map((column) => column.name),
    );
    if (acpStateColumns.size > 0) {
      if (!acpStateColumns.has("model")) this.db.exec("ALTER TABLE conversation_acp_state ADD COLUMN model TEXT NOT NULL DEFAULT ''");
      if (!acpStateColumns.has("context_window")) this.db.exec("ALTER TABLE conversation_acp_state ADD COLUMN context_window INTEGER NOT NULL DEFAULT 0");
      if (!acpStateColumns.has("report")) this.db.exec("ALTER TABLE conversation_acp_state ADD COLUMN report TEXT NOT NULL DEFAULT ''");
    }
    // 运行时设置记录修改者，便于回答「谁把窗口改小了」；旧库留空。
    const runtimeColumns = new Set(
      (this.db.prepare("PRAGMA table_info(runtime_settings)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!runtimeColumns.has("updated_by")) {
      this.db.exec("ALTER TABLE runtime_settings ADD COLUMN updated_by TEXT NOT NULL DEFAULT ''");
    }
    const userColumns = new Set(
      (this.db.prepare("PRAGMA table_info(users)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!userColumns.has("is_admin")) this.db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
    // 被禁用用户：旧库默认全部启用，禁用时同时清空令牌与会话（见 setUserDisabled）。
    if (!userColumns.has("disabled")) this.db.exec("ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0");
    // 最近一次成功登录时间；旧库留空，界面显示“未登录过”。
    if (!userColumns.has("last_login_at")) this.db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT NOT NULL DEFAULT ''");
    // 用户偏好存服务端：换设备或换浏览器登录后仍沿用同样的语言与主题。
    if (!userColumns.has("locale_mode")) this.db.exec("ALTER TABLE users ADD COLUMN locale_mode TEXT NOT NULL DEFAULT 'system'");
    if (!userColumns.has("theme_mode")) this.db.exec("ALTER TABLE users ADD COLUMN theme_mode TEXT NOT NULL DEFAULT 'system'");
    if (!userColumns.has("sticky_question")) this.db.exec("ALTER TABLE users ADD COLUMN sticky_question INTEGER NOT NULL DEFAULT 1");
    // 供应商可属于某个用户；空 owner 表示系统级，迁移时把已有供应商都归为系统级。
    const providerColumns = new Set(
      (this.db.prepare("PRAGMA table_info(model_providers)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!providerColumns.has("owner_user_id")) {
      this.db.exec("ALTER TABLE model_providers ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT ''");
    }
    const adminCount = (this.db.prepare("SELECT COUNT(*) AS count FROM users WHERE is_admin=1").get() as { count: number }).count;
    if (adminCount === 0) {
      const firstUser = this.db.prepare("SELECT id FROM users ORDER BY created_at,id LIMIT 1").get() as { id: string } | undefined;
      if (firstUser) this.db.prepare("UPDATE users SET is_admin=1 WHERE id=?").run(firstUser.id);
    }
    // 对话轮次落库完整过程（思考、中间回复、工具调用），旧库留空由界面回退到工具摘要。
    const turnColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_turns)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!turnColumns.has("process")) this.db.exec("ALTER TABLE conversation_turns ADD COLUMN process TEXT NOT NULL DEFAULT ''");
    // 落库回复使用的模型名，供控制台在复制按钮旁展示；旧库补齐这一列。
    if (!turnColumns.has("model")) this.db.exec("ALTER TABLE conversation_turns ADD COLUMN model TEXT NOT NULL DEFAULT ''");
    // 本轮绑定的上传附件 ID（JSON 数组）；旧库留空表示没有附件。
    if (!turnColumns.has("upload_ids")) this.db.exec("ALTER TABLE conversation_turns ADD COLUMN upload_ids TEXT NOT NULL DEFAULT '[]'");
    if (!turnColumns.has("cache_read_tokens")) this.db.exec("ALTER TABLE conversation_turns ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0");
    if (!turnColumns.has("cache_write_tokens")) this.db.exec("ALTER TABLE conversation_turns ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0");
    // 回复末尾的下一步建议，作为 JSON 数组落库；旧库留空由界面隐藏。
    const freshMessageColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_messages)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!freshMessageColumns.has("suggestions")) {
      this.db.exec("ALTER TABLE conversation_messages ADD COLUMN suggestions TEXT NOT NULL DEFAULT '[]'");
    }
    // 插话与用户消息分开标记，旧库默认都是普通消息。
    if (!freshMessageColumns.has("kind")) {
      this.db.exec("ALTER TABLE conversation_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'message'");
      // 回填历史插话：用户消息时间严格落在某个已开始轮次的起止时间之间，
      // 而发起新轮次的用户消息与轮次 created_at 相同，不会被误判。
      this.db.exec(`
        UPDATE conversation_messages
        SET kind = 'interjection',
            turn_id = (
              SELECT t.id FROM conversation_turns t
              WHERE t.conversation_id = conversation_messages.conversation_id
                AND t.role = 'assistant'
                AND t.created_at < conversation_messages.created_at
                AND conversation_messages.created_at <= t.updated_at
              ORDER BY t.created_at DESC LIMIT 1
            )
        WHERE role = 'user' AND (turn_id IS NULL OR turn_id = '')
          AND EXISTS (
            SELECT 1 FROM conversation_turns t
            WHERE t.conversation_id = conversation_messages.conversation_id
              AND t.role = 'assistant'
              AND t.created_at < conversation_messages.created_at
              AND conversation_messages.created_at <= t.updated_at
          )
      `);
      // 同步补一条过程条目，刷新后插话仍显示在所属轮次里，而不是顶层用户气泡。
      const legacyInterjections = this.db.prepare(
        "SELECT turn_id,content FROM conversation_messages WHERE kind='interjection' AND turn_id IS NOT NULL",
      ).all() as { turn_id: string; content: string }[];
      for (const item of legacyInterjections) {
        const turn = this.db.prepare("SELECT process FROM conversation_turns WHERE id=?").get(item.turn_id) as
          | { process: string }
          | undefined;
        let entries: ConversationProcessEntry[];
        try {
          entries = turn?.process ? readConversationProcess(turn.process) : [];
        } catch {
          entries = [];
        }
        if (entries.some((entry) => entry.kind === "interjection" && entry.text === item.content)) continue;
        entries.push({ kind: "interjection", text: item.content });
        this.db.prepare("UPDATE conversation_turns SET process=? WHERE id=?")
          .run(JSON.stringify(sanitizeConversationProcess(entries)), item.turn_id);
      }
    }
    // 对话现在只绑定仓库分支，移除旧版本按 Issue/MR 区分目标时留下的列。
    const conversationColumns = this.db.prepare("PRAGMA table_info(conversations)").all() as { name: string }[];
    const legacyConversationColumns = new Set(conversationColumns.map((column) => column.name));
    for (const name of ["target_type", "target_iid", "target_title"]) {
      if (legacyConversationColumns.has(name)) this.db.exec(`ALTER TABLE conversations DROP COLUMN ${name}`);
    }
    // 旧版本误把 model 列加到了 conversations；模型名记录在 conversation_turns 上。
    if (legacyConversationColumns.has("model")) this.db.exec("ALTER TABLE conversations DROP COLUMN model");
    // 跨轮滚动摘要：记录被裁剪历史压缩出的摘要，以及摘要覆盖到的消息边界。
    for (const [name, definition] of Object.entries({
      summary: "TEXT NOT NULL DEFAULT ''",
      summary_message_id: "TEXT NOT NULL DEFAULT ''",
      // 对话模式：统一为可读可写，旧库补齐时直接落在 gitlab 模式。
      mode: "TEXT NOT NULL DEFAULT 'gitlab'",
      // 同步基线：旧库由下面的回填逻辑从最近一轮的 head_sha 补齐。
      base_sha: "TEXT NOT NULL DEFAULT ''",
      base_branch: "TEXT NOT NULL DEFAULT ''",
      // 模型生成的标题：旧库留空，首次生成后写入。
      title: "TEXT NOT NULL DEFAULT ''",
      // 归档标记：旧库默认未归档。
      archived: "INTEGER NOT NULL DEFAULT 0",
      // 会话归属的 GitLab 用户；空值代表旧数据，迁移时会被清理。
      owner_user_id: "TEXT NOT NULL DEFAULT ''",
    })) {
      if (!legacyConversationColumns.has(name)) {
        this.db.exec(`ALTER TABLE conversations ADD COLUMN ${name} ${definition}`);
      }
    }
    // 用户级会话是全新的数据模型：旧会话没有归属用户，按约定整体丢弃一次。
    const ownerMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:user-owned-conversations'")
      .get() as { value: string } | undefined;
    if (!ownerMigration) {
      // 该迁移早于上下文快照表；即使旧库里意外存在也一并清掉，避免孤儿行。
      this.db.exec("DELETE FROM conversation_context_snapshots");
      this.db.exec("DELETE FROM conversations");
      const now = new Date().toISOString();
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:user-owned-conversations", now, now, "migration");
      // 旧的控制台 Basic 凭据不再使用。
      this.db.exec("DELETE FROM runtime_settings WHERE key IN ('operations_username','operations_password')");
    }
    // 旧压缩引擎的设置键已彻底移除，清掉数据库中残留的覆盖值。
    const legacyContextSettingsMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:drop-legacy-context-settings'")
      .get() as { value: string } | undefined;
    if (!legacyContextSettingsMigration) {
      this.db.exec(
        "DELETE FROM runtime_settings WHERE key IN ('context_engine','compaction_trigger_percent','compaction_dynamic_threshold')",
      );
      const now = new Date().toISOString();
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:drop-legacy-context-settings", now, now, "migration");
    }
    // 自适应阈值已移除，旧的增长样本表不再被读写；一次性删掉遗留数据。
    const samplesTableMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:drop-compaction-samples'")
      .get() as { value: string } | undefined;
    if (!samplesTableMigration) {
      this.db.exec("DROP TABLE IF EXISTS conversation_compaction_samples");
      const now = new Date().toISOString();
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:drop-compaction-samples", now, now, "migration");
    }
    // 同步基线：旧库没有该列，按最近一轮的轮次快照回填；新建会话在首轮开始时补齐。
    const baseShaMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:conversation-base-sha'")
      .get() as { value: string } | undefined;
    if (!baseShaMigration) {
      this.db.exec(
        "UPDATE conversations SET base_sha = COALESCE((SELECT head_sha FROM conversation_turns WHERE conversation_id=conversations.id AND role='assistant' ORDER BY created_at DESC,id DESC LIMIT 1), '') WHERE base_sha='';" +
        "UPDATE conversations SET base_branch = target_branch WHERE base_branch=''",
      );
      const now = new Date().toISOString();
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:conversation-base-sha", now, now, "migration");
    }
    // 对话不再区分只读/可写：把所有旧模式统一迁移到可读可写的 gitlab 模式。
    const modeMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:read-write-conversations'")
      .get() as { value: string } | undefined;
    if (!modeMigration) {
      this.db.exec("UPDATE conversations SET mode='gitlab' WHERE mode <> 'gitlab'");
      const now = new Date().toISOString();
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:read-write-conversations", now, now, "migration");
    }
    // GitLab 读/写 PAT 已移除：清掉数据库里可能残留的长期密钥。
    const gitlabTokenMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:no-shared-gitlab-tokens'")
      .get() as { value: string } | undefined;
    if (!gitlabTokenMigration) {
      this.db.exec("DELETE FROM runtime_settings WHERE key IN ('gitlab_read_token','gitlab_token')");
      const now = new Date().toISOString();
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:no-shared-gitlab-tokens", now, now, "migration");
    }
    // 旧库模型表没有视觉能力列；默认关闭，升级后由管理员在模型管理里开启。
    const providerModelColumns = new Set(
      (this.db.prepare("PRAGMA table_info(provider_models)").all() as { name: string }[]).map((column) => column.name),
    );
    if (!providerModelColumns.has("supports_vision")) {
      this.db.exec("ALTER TABLE provider_models ADD COLUMN supports_vision INTEGER NOT NULL DEFAULT 0");
    }
    // 用户消息需要记住随消息上传的附件，旧库补列为空数组。
    const messageColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_messages)").all() as { name: string }[]).map((column) => column.name),
    );
    const messageSnapshotMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:message-attachment-snapshot'")
      .get() as { value: string } | undefined;
    if (!messageSnapshotMigration) {
      if (!messageColumns.has("upload_snapshot")) {
        this.db.exec("ALTER TABLE conversation_messages ADD COLUMN upload_snapshot TEXT NOT NULL DEFAULT '[]'");
      }
      // 旧轮次把附件 ID 存在 turn.upload_ids，按它回填消息快照，历史对话也能显示附件。
      const turns = this.db.prepare(
        "SELECT user_message_id,upload_ids FROM conversation_turns WHERE user_message_id<>'' AND upload_ids<>'[]'",
      ).all() as { user_message_id: string; upload_ids: string }[];
      const update = this.db.prepare("UPDATE conversation_messages SET upload_snapshot=? WHERE id=? AND upload_snapshot='[]'");
      for (const turn of turns) {
        let ids: unknown;
        try { ids = JSON.parse(turn.upload_ids); } catch { continue; }
        if (!Array.isArray(ids)) continue;
        const snapshot = ids.flatMap((id) => {
          if (typeof id !== "string") return [];
          const upload = this.getConversationUpload(id);
          return upload ? [{
            id: upload.id, filename: upload.filename, mime: upload.mime, sizeBytes: upload.sizeBytes,
          }] : [];
        });
        if (snapshot.length > 0) update.run(JSON.stringify(snapshot), turn.user_message_id);
      }
      const now = new Date().toISOString();
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:message-attachment-snapshot", now, now, "migration");
    }
    // 旧版本把错过的一次性任务留在 active，并用 9999 哨兵当下次触发时间；统一标为已完成。
    const stuckOnceMigration = this.db
      .prepare("SELECT value FROM runtime_settings WHERE key='schema:finish-stuck-once-tasks'")
      .get() as { value: string } | undefined;
    if (!stuckOnceMigration) {
      const now = new Date().toISOString();
      this.db.prepare(
        "UPDATE scheduled_tasks SET status='done',next_run_at=?,last_status=COALESCE(NULLIF(last_status,''),'missed'),updated_at=? WHERE kind='once' AND status='active' AND next_run_at LIKE '9999%'",
      ).run(now, now);
      this.db
        .prepare("INSERT INTO runtime_settings(key,value,updated_at,updated_by) VALUES(?,?,?,?)")
        .run("schema:finish-stuck-once-tasks", now, now, "migration");
    }
    this.db.prepare("DELETE FROM user_sessions WHERE expires_at <= ?").run(Date.now());
    // 早期模型可能把整段回答当作标题；按当前规则收敛已有的长标题。
    for (const row of this.db.prepare("SELECT id,title FROM conversations WHERE title != ''").all() as {
      id: string;
      title: string;
    }[]) {
      const language: ResponseLanguage = /[一-龥]/.test(row.title) ? "zh-CN" : "en";
      const normalized = normalizeConversationTitle(row.title, language);
      if (normalized !== row.title) {
        this.db.prepare("UPDATE conversations SET title=? WHERE id=?").run(normalized, row.id);
      }
    }
    this.backfillConversationTurns();
    // turn_id 可能由上面的 ALTER 补齐，索引必须等列存在后再创建。
    this.db.exec("CREATE INDEX IF NOT EXISTS conversation_trace_turn_started_idx ON conversation_trace(turn_id,started_at,id)");
    this.db.exec("CREATE INDEX IF NOT EXISTS execution_steps_turn_started_idx ON execution_steps(turn_id,started_at,id)");
  }

  /** 技能已迁移到磁盘；旧表只在迁移成功后由 SkillStore 调用删除。 */
  dropSkillTables(): void {
    this.db.exec("DROP TABLE IF EXISTS skill_packs; DROP TABLE IF EXISTS conversation_skills;");
  }

  /**
   * 迁移到磁盘前一次性导出旧技能行。兼容没有 document 列的早期 schema，
   * 保证老库升级不会丢技能；新方法不再写这些表。
   */
  legacySkillsForMigration(): Array<{
    name: string; document: string; isSystem: boolean; packId: string;
    createdAt: string; updatedAt: string;
  }> {
    if (!this.hasTable("conversation_skills")) return [];
    const columns = new Set((this.db.prepare("PRAGMA table_info(conversation_skills)").all() as { name: string }[]).map((row) => row.name));
    return (this.db.prepare("SELECT * FROM conversation_skills").all() as Record<string, unknown>[]).map((row) => {
      let document = typeof row.document === "string" ? row.document : "";
      if (!document) {
        const metadata: Record<string, string> = {};
        if (columns.has("metadata")) {
          const raw: unknown = typeof row.metadata === "string" ? JSON.parse(row.metadata) : row.metadata;
          if (raw && typeof raw === "object" && !Array.isArray(raw)) {
            for (const [key, value] of Object.entries(raw as Record<string, unknown>)) metadata[key] = String(value);
          }
        }
        if (columns.has("quick_action") && row.quick_action) metadata["corvex-quick-action"] = "true";
        if (columns.has("quick_label") && row.quick_label) metadata["corvex-quick-label"] = String(row.quick_label);
        const metadataLines = Object.entries(metadata).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`);
        document = [
          "---",
          `name: ${JSON.stringify(String(row.name ?? ""))}`,
          `description: ${JSON.stringify(columns.has("description") ? String(row.description ?? "") : "")}`,
          ...(metadataLines.length ? ["metadata:", ...metadataLines] : []),
          "---",
          "",
          columns.has("content") ? String(row.content ?? "") : "",
          "",
        ].join("\n");
      }
      return {
        name: String(row.name ?? ""),
        document,
        isSystem: Number(row.is_system) === 1,
        packId: typeof row.pack_id === "string" ? row.pack_id : "",
        createdAt: typeof row.created_at === "string" ? row.created_at : "",
        updatedAt: typeof row.updated_at === "string" ? row.updated_at : "",
      };
    });
  }

  legacySkillPacksForMigration(): Array<{ id: string; name: string; archive: Buffer | undefined }> {
    if (!this.hasTable("skill_packs")) return [];
    const rows = this.db.prepare("SELECT id,name,archive FROM skill_packs").all() as Array<{ id: string; name: string; archive: Buffer | null }>;
    return rows.map((row) => ({ id: row.id, name: row.name, archive: row.archive ? Buffer.from(row.archive) : undefined }));
  }

  private hasTable(name: string): boolean {
    return (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)) !== undefined;
  }


  /**
   * 把旧版 `chat_sessions` / `chat_session_messages` 表重命名为对话命名，并把
   * 对话消息的 `event_id` 改为轮次列 `turn_id`。SQLite 的 RENAME 会自动改写子表
   * 外键、索引和触发器，因此保留既有数据；重命名后再由 `migrate()` 建表语句补齐新列。
   */
  private migrateLegacyConversationSchema(): void {
    const tables = new Set(
      (this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
        .map((row) => row.name),
    );
    if (tables.has("chat_session_messages")) {
      this.db.exec("ALTER TABLE chat_session_messages RENAME TO conversation_messages");
    }
    if (tables.has("chat_sessions")) this.db.exec("ALTER TABLE chat_sessions RENAME TO conversations");
    const messageColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_messages)").all() as { name: string }[])
        .map((column) => column.name),
    );
    if (messageColumns.has("session_id") && !messageColumns.has("conversation_id")) {
      this.db.exec("ALTER TABLE conversation_messages RENAME COLUMN session_id TO conversation_id");
    }
    if (messageColumns.has("event_id") && !messageColumns.has("turn_id")) {
      this.db.exec("ALTER TABLE conversation_messages RENAME COLUMN event_id TO turn_id");
    }
  }

  /**
   * 为旧库补齐对话轮次：按既有助手消息生成一轮，并把助手消息的轮次列指向该轮次。
   */
  private backfillConversationTurns(): void {
    const messageColumns = new Set(
      (this.db.prepare("PRAGMA table_info(conversation_messages)").all() as { name: string }[])
        .map((column) => column.name),
    );
    if (!messageColumns.has("turn_id")) return;
    // 旧库的 `turn_id` 存的是对话任务 ID，沿用为轮次主键，轨迹与消息才能继续关联。
    this.db.exec(`
      INSERT INTO conversation_turns
        (id,conversation_id,message_id,user_message_id,role,status,request,head_sha,actor_id,attempt_count,last_error,created_at,updated_at)
      SELECT COALESCE(NULLIF(m.turn_id,''), m.id), m.conversation_id, m.id, NULL, 'assistant',
        CASE m.status WHEN 'queued' THEN 'queued' WHEN 'running' THEN 'running'
             WHEN 'completed' THEN 'completed' ELSE 'failed' END,
        m.content, m.head_sha, 0, 0, '', m.created_at, m.updated_at
      FROM conversation_messages m
      WHERE m.role='assistant' AND NOT EXISTS (SELECT 1 FROM conversation_turns t WHERE t.id=COALESCE(NULLIF(m.turn_id,''), m.id))
    `);
    this.db.exec(`
      UPDATE conversation_messages SET turn_id = (SELECT t.id FROM conversation_turns t WHERE t.message_id = conversation_messages.id)
      WHERE role='assistant' AND (turn_id IS NULL OR turn_id='' OR turn_id NOT IN (SELECT id FROM conversation_turns))
    `);
  }

}
