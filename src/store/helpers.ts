/**
 * AppStore 的纯函数模块级 helper：行解析、序列化、脱敏与限长。
 * 这些函数无状态，只依赖 SQLite 行数据与脱敏常量，可安全独立于 AppStore 类。
 * 常量与类型由 store.ts 定义并 export，本模块按需导入，避免循环依赖。
 */
import { Buffer } from "node:buffer";
import type { ContextSnapshotData } from "../agent/extensions/context-inspect/index.js";
import {
  redactHostPaths,
  redactModelFacingText,
  redactSensitiveText,
  sanitizeSensitiveText,
  sanitizeSensitiveValue,
} from "../redact.js";
import {
  isConversationTurnStatus,
  isModelTaskType,
  type ConversationProcessEntry,
  type ExecutionStep,
  type ExecutionStepStatus,
  type ModelCallMetric,
  type ScheduledTaskCard,
  type TraceEntry,
  type TraceScope,
} from "../model.js";
import type { ConversationTurnRow } from "../store.js";
import {
  maxConversationExecOutputChars,
  maxConversationProcessBytes,
  maxConversationProcessEntries,
  maxConversationProcessInputChars,
  maxConversationProcessTextChars,
  maxConversationToolOutputBytes,
  maxExecutionPayloadBytes,
} from "../store.js";

/** SQLite 列值必须为 string，否则抛错。 */
export function stringColumn(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  if (typeof value !== "string") throw new Error(`SQLite column "${name}" is not text`);
  return value;
}

/** 解析落库里的 ID 数组；坏数据按空数组处理。 */
export function parseStoredIds(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** SQLite 列值必须为 safe integer，否则抛错。 */
export function numberColumn(row: Record<string, unknown>, name: string): number {
  const value = row[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`SQLite column "${name}" is not a safe integer`);
  }
  return value;
}

/** 轨迹归属的轮次 ID；校验为空或超长时抛错。 */
export function traceScopeId(scope: TraceScope): string {
  const id = scope.turnId;
  if (!id.trim() || id.length > 256) throw new Error("trace scope ID is invalid");
  return id;
}

/**
 * 对话轮次从创建到最近更新的耗时（毫秒）。仅终态轮次的耗时已确定；
 * 时间缺失或倒序（时钟回拨）时返回 null，避免统计出现负值。
 */
export function turnDurationMs(createdAt: string, updatedAt: string, isTerminal: boolean): number | null {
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
export function serializeContextItems(items: ContextSnapshotData["items"]): string {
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

/**
 * 把轨迹输入/输出序列化为落库文本：先按结构脱敏，再对宿主绝对路径脱敏，
 * 超出字节上限时退化为「带 preview 的截断信封」并自适应缩小预览。
 */
export function serializeTraceValue(value: unknown): string | null {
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
export function sanitizeTraceString(value: string | null): string | null {
  if (value === null) return null;
  const sanitized = redactHostPaths(sanitizeSensitiveText(value));
  if (Buffer.byteLength(sanitized) <= maxExecutionPayloadBytes) return sanitized;
  return serializeTraceValue(sanitized);
}

/**
 * 净化并限长对话过程条目：与轨迹共用同一套凭证脱敏规则，
 * 工具参数再按字段过滤，避免把密钥或整段文件读进过程快照。
 */
export function sanitizeConversationProcess(entries: readonly ConversationProcessEntry[]): ConversationProcessEntry[] {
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

/** 读取落库的下一步建议：只接受字符串数组并限长，损坏数据按空处理。 */
export function parseStoredSuggestions(raw: string): string[] {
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
export function readStoredExecOutput(
  value: unknown,
): NonNullable<Extract<ConversationProcessEntry, { kind: "tool" }>["execOutput"]> | undefined {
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

/**
 * 读取落库的计划任务卡片；字段逐项校验，旧数据里形状不符的直接忽略。
 */
export function readStoredScheduleCard(value: unknown): ScheduledTaskCard | undefined {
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

/**
 * 从 SQLite 文本读取对话过程条目：逐项校验 shape，未知或损坏的条目直接丢弃，
 * 保证列表接口不会因脏数据失败；末尾按 maxConversationProcessEntries 截断。
 */
export function readConversationProcess(raw: string): ConversationProcessEntry[] {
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

/**
 * 把 SQLite 一行映射为 ConversationTurnRow；列类型不符或轮次状态非法时抛错，
 * 让数据损坏在读取边界就暴露，而不是流到业务逻辑里。
 */
export function readConversationTurnRow(row: Record<string, unknown> | undefined): ConversationTurnRow | undefined {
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

/** 把 SQLite 一行映射为模型调用指标；taskType / outcome 非法时抛错。 */
export function readModelCallMetric(row: Record<string, unknown>): ModelCallMetric {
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

/**
 * 把 SQLite 一行映射为轨迹条目；kind / status 非法时抛错，
 * 可空数值与字符串列按 null 处理，子代理 run 关联仅在存在时带上。
 */
export function readTrace(row: Record<string, unknown>): TraceEntry {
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

/**
 * 把 SQLite 一行映射为执行步骤；status 不在已知集合时抛错，
 * 输入/输出保留 JSON 文本，由调用方按需解析。
 */
export function readExecutionStep(row: Record<string, unknown>): ExecutionStep {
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
