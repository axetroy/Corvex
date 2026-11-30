/**
 * 上下文引擎灰度对比：对已有会话的历史离线运行两套引擎的判定逻辑，
 * 输出结构化的决策差异，帮助决定是否把默认引擎切到 acp-kernel。
 *
 * 这是决策对比，不调用模型、不改写会话、不产生真实压缩；token 使用保守估算。
 */

import type { CorvexConfig } from "../config/config.js";
import type { AppStore } from "../store.js";
import type { Conversation, ConversationMessage } from "../model.js";
import { AcpContextEngine } from "../agent/context-engine/acp/index.js";
import { estimateConservativeTokens } from "../agent/budget.js";
import { resolveAdaptiveCompactionThreshold } from "../agent/adaptive-compaction.js";

export interface ContextAbRow {
  conversationId: string;
  title: string;
  turns: number;
  tokens: number;
  corvex: { threshold: number; growth: number; wouldCompact: boolean };
  acp: {
    contextUsage: number;
    shouldInject: boolean;
    reason: string;
    compressibleTokens: number;
    activeBlocks: number;
    tokensCompressed: number;
  };
}

/** 只取已结束的普通消息，与轮次注入的口径一致。 */
function historyMessages(conversation: Conversation): { role: "user" | "assistant"; content: string }[] {
  return conversation.messages
    .filter((message: ConversationMessage) => message.kind === "message" && message.status === "completed")
    .map((message) => ({ role: message.role, content: message.content }));
}

function historyTokens(messages: readonly { content: string }[]): number {
  return estimateConservativeTokens(messages.map((message) => message.content).join("\n"));
}

/** 对单个会话计算两套引擎的判定。ACP 引擎不落盘，状态仅存在于本次调用。 */
export async function analyzeConversation(
  store: AppStore,
  config: CorvexConfig,
  conversation: Conversation,
): Promise<ContextAbRow> {
  const messages = historyMessages(conversation);
  const tokens = historyTokens(messages);
  const ratio = Math.max(0.5, Math.min(0.95, (config.agent.compactionTriggerPercent ?? 85) / 100));
  const hardCap = config.agent.contextWindow - config.agent.maxOutputTokens - 1_024;
  const baseThreshold = Math.max(
    1_024,
    Math.min(Math.floor(config.agent.contextWindow * ratio), hardCap),
  );
  const baselineTokens = historyTokens(messages.slice(0, Math.max(0, messages.length - 2)));
  const growth = Math.max(0, tokens - baselineTokens);
  const adaptive = resolveAdaptiveCompactionThreshold({
    window: config.agent.contextWindow,
    baseThreshold,
    capThreshold: hardCap,
    growth,
    previous: store.getCompactionSamples(conversation.id),
  });

  const engine = new AcpContextEngine({
    conversationId: conversation.id,
    model: config.agent.model,
    contextWindow: config.agent.contextWindow,
    compactionTriggerPercent: config.agent.compactionTriggerPercent,
  });
  const acp = await engine.analyze(messages, tokens);

  return {
    conversationId: conversation.id,
    title: conversation.title,
    turns: conversation.turnCount,
    tokens,
    corvex: { threshold: adaptive.threshold, growth, wouldCompact: tokens >= adaptive.threshold },
    acp,
  };
}

/** 把对比结果渲染成 Markdown 报告。 */
export function renderContextAbReport(rows: readonly ContextAbRow[]): string {
  const lines = [
    "# Context engine A/B",
    "",
    `- conversations: ${rows.length}`,
    `- corvex would compact: ${rows.filter((row) => row.corvex.wouldCompact).length}`,
    `- acp would nudge: ${rows.filter((row) => row.acp.shouldInject).length}`,
    "",
    "| conversation | turns | tokens | corvex threshold | corvex compact? | acp usage | acp nudge? | compressible | blocks |",
    "|---|---:|---:|---:|:---:|---:|:---:|---:|---:|",
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.title || row.conversationId.slice(0, 8)} | ${row.turns} | ${row.tokens} | ${row.corvex.threshold} | ${row.corvex.wouldCompact ? "yes" : "no"} | ${row.acp.contextUsage.toFixed(3)} | ${row.acp.shouldInject ? "yes" : "no"} | ${row.acp.compressibleTokens} | ${row.acp.activeBlocks} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
