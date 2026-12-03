/**
 * 上下文治理报告：对已有会话的历史离线运行 ACP 判定逻辑，
 * 输出结构化的上下文占用与可压缩量，便于排查压缩是否及时触发。
 *
 * 不调用模型、不改写会话；token 使用保守估算。
 */

import type { CorvexConfig } from "../config/config.js";
import type { AppStore } from "../store.js";
import type { Conversation, ConversationMessage } from "../model.js";
import { AcpContextEngine } from "../agent/context-engine/acp/index.js";
import { estimateConservativeTokens } from "../agent/budget.js";

export interface ContextReportRow {
  conversationId: string;
  title: string;
  turns: number;
  tokens: number;
  contextUsage: number;
  shouldInject: boolean;
  reason: string;
  compressibleTokens: number;
  activeBlocks: number;
  tokensCompressed: number;
}

type AnalysisMessage = Record<string, unknown>;

function partText(part: unknown): string {
  if (!part || typeof part !== "object") return "";
  const item = part as Record<string, unknown>;
  if (typeof item.text === "string") return item.text;
  if (typeof item.thinking === "string" && item.redacted !== true) return item.thinking;
  return "";
}

function messageText(message: AnalysisMessage): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(partText).join("\n");
}

/**
 * 优先用持久化的 Pi 会话条目：它包含工具结果与思考，才接近模型真正看到的上下文。
 * 没有会话条目（旧会话/已清理）时退回对话消息正文。
 */
function historyMessages(store: AppStore, conversation: Conversation): AnalysisMessage[] {
  const raw = store.conversationSessionEntries(conversation.id);
  if (raw) {
    try {
      const entries = JSON.parse(raw) as Array<Record<string, unknown>>;
      const messages = entries.flatMap<AnalysisMessage>((entry) => {
        if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") return [];
        const message = entry.message as AnalysisMessage;
        const role = message.role;
        if (role === "user" || role === "assistant") {
          return [{ role, content: messageText(message) }];
        }
        if (role === "toolResult") {
          return [{
            role: "toolResult",
            toolName: typeof message.toolName === "string" ? message.toolName : undefined,
            toolCallId: typeof message.toolCallId === "string" ? message.toolCallId : undefined,
            content: [{ type: "text", text: messageText(message) }],
          }];
        }
        return [];
      });
      if (messages.length > 0) return messages;
    } catch {
      // 会话条目损坏时退回正文，不影响报告工具可用性。
    }
  }
  return conversation.messages
    .filter((message: ConversationMessage) => message.kind === "message" && message.status === "completed")
    .map((message): AnalysisMessage => ({ role: message.role, content: message.content }));
}

function historyTokens(messages: readonly AnalysisMessage[]): number {
  return estimateConservativeTokens(messages.map(messageText).join("\n"));
}

/** 对单个会话运行 ACP 判定；引擎不落盘，状态只存在于本次调用。 */
export async function analyzeConversation(
  store: AppStore,
  config: CorvexConfig,
  conversation: Conversation,
): Promise<ContextReportRow> {
  const messages = historyMessages(store, conversation);
  const tokens = historyTokens(messages);
  const activeModel = conversation.ownerUserId
    ? store.getActiveModelForUser(conversation.ownerUserId)
    : store.getActiveModel();
  const engine = new AcpContextEngine({
    conversationId: conversation.id,
    model: activeModel?.model.name ?? "",
    contextWindow: activeModel?.model.contextWindow ?? config.agent.contextWindow,
  });
  const analysis = await engine.analyze(messages, tokens);

  return {
    conversationId: conversation.id,
    title: conversation.title,
    turns: conversation.turnCount,
    tokens,
    ...analysis,
  };
}

/** 把报告结果渲染成 Markdown 表格。 */
export function renderContextReport(rows: readonly ContextReportRow[]): string {
  const lines = [
    "# Context governance report",
    "",
    `- conversations: ${rows.length}`,
    `- would nudge: ${rows.filter((row) => row.shouldInject).length}`,
    "",
    "| conversation | turns | tokens | context usage | nudge? | compressible | active blocks |",
    "|---|---:|---:|---:|:---:|---:|---:|",
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.title || row.conversationId.slice(0, 8)} | ${row.turns} | ${row.tokens} | ${row.contextUsage.toFixed(3)} | ${row.shouldInject ? "yes" : "no"} | ${row.compressibleTokens} | ${row.activeBlocks} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
