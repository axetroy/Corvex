import type { AppStore } from "../store.js";
import type { ConversationFeedback } from "../model.js";
import { redactModelFacingText, sanitizeSensitiveValue } from "../redact.js";

/** 导出 JSON 的总字节上限；超出时自动收缩单字段预算并在文件里标注 truncated。 */
const maxExportBytes = 8 << 20;
/** 单条文本字段的初始预算，逐轮减半直到整体装得下。 */
const initialFieldBudget = 32 << 10;
/** 单段列表最多保留的条目数；与 sanitizeSensitiveValue 的截断上限一致。 */
const maxSectionEntries = 500;

export interface FeedbackExport {
  filename: string;
  body: Buffer;
  truncated: boolean;
}

function clip(value: string | null | undefined, budget: number): string {
  const safe = redactModelFacingText(value ?? "");
  if (safe.length <= budget) return safe;
  return `${safe.slice(0, budget)}\n[TRUNCATED ${safe.length - budget} chars]`;
}

function section<T>(items: readonly T[] | undefined): { items: T[]; truncated: boolean } {
  const source = items ?? [];
  return {
    items: source.slice(0, maxSectionEntries),
    truncated: source.length > maxSectionEntries,
  };
}

/**
 * 把反馈关联的会话序列化为可下载 JSON。
 * 用户请求与助手回复是原文入库，轨迹虽已落库脱敏，这里仍统一二次脱敏 + 限长；
 * 绝不携带用户令牌、宿主绝对路径或超出上限的原始负载。
 */
export function buildFeedbackExport(
  store: AppStore,
  feedback: ConversationFeedback,
): FeedbackExport | undefined {
  const conversation = store.getConversation(feedback.conversationId);
  if (!conversation) return undefined;
  const full = store.getConversationTurns(feedback.conversationId);

  let budget = initialFieldBudget;
  for (;;) {
    const messages = section(conversation.messages);
    const turns = section(full?.turns);
    const trajectory = section(full?.trajectory);
    const events = section(full?.events);
    const payload = {
      format: "corvex-conversation-feedback/v1",
      exportedAt: new Date().toISOString(),
      truncated: false as boolean,
      feedback: {
        id: feedback.id,
        conversationId: feedback.conversationId,
        turnId: feedback.turnId,
        submittedAt: feedback.createdAt,
        content: clip(feedback.content, budget),
        status: feedback.status,
        note: clip(feedback.note, budget),
      },
      conversation: {
        id: conversation.id,
        title: clip(conversation.title, budget),
        projectId: conversation.projectId,
        projectName: clip(conversation.projectName, budget),
        targetBranch: clip(conversation.targetBranch, budget),
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        turnCount: conversation.turnCount,
        ownerUserId: conversation.ownerUserId,
      },
      messages: messages.items.map((message) => ({
        id: message.id,
        role: message.role,
        kind: message.kind,
        content: clip(message.content, budget),
        turnId: message.turnId,
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
        attachments: message.attachments.map((item) => ({
          filename: clip(item.filename, budget), mime: item.mime, sizeBytes: item.sizeBytes,
        })),
      })),
      turns: turns.items.map((turn) => ({
        turnId: turn.turnId,
        status: turn.status,
        request: clip(turn.request, budget),
        headSha: turn.headSha,
        attemptCount: turn.attemptCount,
        createdAt: turn.createdAt,
        updatedAt: turn.updatedAt,
        lastError: clip(turn.lastError, budget),
      })),
      trajectory: trajectory.items.map((entry) => ({
        id: entry.id,
        turnId: entry.turnId,
        attempt: entry.attempt,
        round: entry.round,
        kind: entry.kind,
        name: entry.name,
        status: entry.status,
        startedAt: entry.startedAt,
        finishedAt: entry.finishedAt,
        durationMs: entry.durationMs,
        model: entry.model,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        input: clip(entry.input, budget),
        output: clip(entry.output, budget),
        schema: clip(entry.schema, budget),
        rawContent: clip(entry.rawContent, budget),
        errorDetail: clip(entry.errorDetail, budget),
      })),
      events: events.items.map((entry) => ({
        id: entry.id,
        turnId: entry.turnId,
        attempt: entry.attempt,
        step: entry.step,
        status: entry.status,
        startedAt: entry.startedAt,
        finishedAt: entry.finishedAt,
        durationMs: entry.durationMs,
        input: clip(entry.input, budget),
        output: clip(entry.output, budget),
        errorDetail: clip(entry.errorDetail, budget),
      })),
    };
    payload.truncated = messages.truncated || turns.truncated || trajectory.truncated || events.truncated;
    const json = JSON.stringify(sanitizeSensitiveValue(payload));
    if (Buffer.byteLength(json) <= maxExportBytes || budget <= 256) {
      if (Buffer.byteLength(json) > maxExportBytes) payload.truncated = true;
      return {
        filename: `conversation-${feedback.conversationId.slice(0, 8)}-${feedback.id.slice(0, 8)}.json`,
        body: Buffer.from(Buffer.byteLength(json) <= maxExportBytes
          ? json
          : JSON.stringify({ ...payload, format: "corvex-conversation-feedback/v1", note: "[EXPORT TRUNCATED]", messages: [], turns: [], trajectory: [], events: [] })),
        truncated: payload.truncated,
      };
    }
    budget = Math.max(256, Math.floor(budget / 2));
  }
}
