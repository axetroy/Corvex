import type { AppStore } from "../store.js";
import type { ConversationFeedback } from "../model.js";
import { redactModelFacingText } from "../redact.js";

/** 导出 Markdown 的总字节上限；超出时自动收缩单字段预算并在文件里标注 truncated。 */
const maxExportBytes = 8 << 20;
/** 单条文本字段的初始预算，逐轮减半直到整体装得下。 */
const initialFieldBudget = 32 << 10;
/** 单段列表最多保留的条目数。 */
const maxSectionEntries = 500;
/** 轨迹字段在 Issue 里的展示上限；LLM 原始请求另含整段 Session，不写入 Issue。 */
const maxTraceFieldChars = 2000;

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
  return { items: source.slice(0, maxSectionEntries), truncated: source.length > maxSectionEntries };
}

/** 四反引号围栏，避免正文里的 ``` 提前闭合代码块。 */
function codeBlock(value: string): string {
  return `\n\`\`\`\n${value.trimEnd()}\n\`\`\`\n`;
}

function bullet(label: string, value: string): string {
  return `- **${label}**：${value || "—"}\n`;
}

/**
 * 把反馈关联的会话整理成一份可直接交给 Agent 的 Markdown Issue：
 * 上半部分是定位问题的上下文，下半部分是逐轮请求、回复、工具轨迹与执行步骤。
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
    const truncated = messages.truncated || turns.truncated || trajectory.truncated || events.truncated;

    const lines: string[] = [];
    lines.push(`# BUG 反馈：${clip(conversation.title, budget) || feedback.conversationId}\n`);
    lines.push("> 由 Corvex 反馈导出，包含定位上下文与完整会话记录，可直接交给 Agent 分析。\n");
    if (truncated) lines.push("> ⚠️ 内容超出导出上限，已按字段与条目数截断。\n");

    lines.push("\n## 上下文\n");
    lines.push(bullet("反馈 ID", feedback.id));
    lines.push(bullet("会话 ID", feedback.conversationId));
    lines.push(bullet("当前轮次", feedback.turnId));
    lines.push(bullet("项目", `${conversation.projectName} (${conversation.projectId})`));
    lines.push(bullet("目标分支", clip(conversation.targetBranch, budget)));
    lines.push(bullet("同步基线", `${clip(conversation.baseBranch, budget)} @ ${clip(conversation.baseSha, budget)}`));
    lines.push(bullet("提交人", feedback.username));
    lines.push(bullet("提交时间", feedback.createdAt));
    lines.push(bullet("处理状态", feedback.status));
    lines.push(bullet("处理备注", clip(feedback.note, budget)));
    lines.push(bullet("导出时间", new Date().toISOString()));

    lines.push("\n## 反馈内容\n");
    lines.push(codeBlock(clip(feedback.content, budget)));

    lines.push("\n## 会话记录\n");
    if (turns.items.length === 0) lines.push("（暂无轮次）\n");
    turns.items.forEach((turn, index) => {
      const traceBudget = Math.min(budget, maxTraceFieldChars);
      lines.push(`\n### 第 ${index + 1} 轮 · ${turn.turnId}\n`);
      lines.push(bullet("状态", turn.status));
      lines.push(bullet("时间", `${turn.createdAt} → ${turn.updatedAt}`));
      lines.push(bullet("固定提交", turn.headSha));
      lines.push(bullet("尝试次数", String(turn.attemptCount)));
      if (turn.lastError) lines.push(bullet("错误", clip(turn.lastError, budget)));

      lines.push("\n**用户输入**\n");
      lines.push(codeBlock(clip(turn.request, budget)));

      const answer = messages.items.find((message) => message.role === "assistant" && message.turnId === turn.turnId);
      if (answer) {
        lines.push("\n**助手回复**\n");
        lines.push(codeBlock(clip(answer.content, budget)));
      }

      const turnTrace = trajectory.items.filter((entry) => entry.turnId === turn.turnId);
      if (turnTrace.length > 0) {
        lines.push("\n**轨迹**\n");
        for (const entry of turnTrace) {
          lines.push(`- [${entry.kind}] ${entry.name} · ${entry.status}${entry.durationMs === null ? "" : ` · ${entry.durationMs}ms`}${entry.round === null ? "" : ` · 第 ${entry.round} 轮`}\n`);
          // LLM 轨迹的 rawContent/input 是整段模型请求（含系统提示词与历史），
          // 体积可达数 MiB 且对定位 BUG 无增益；Issue 只保留用量等结构化信息。
          if (entry.kind === "llm") {
            lines.push(`  - Token：输入 ${entry.inputTokens ?? 0} / 输出 ${entry.outputTokens ?? 0}\n`);
          } else {
            if (entry.input) lines.push(`  - 输入：${clip(entry.input, traceBudget).replace(/\n/g, " ")}\n`);
            if (entry.output) lines.push(`  - 输出：${clip(entry.output, traceBudget).replace(/\n/g, " ")}\n`);
            if (entry.errorDetail) lines.push(`  - 错误：${clip(entry.errorDetail, traceBudget).replace(/\n/g, " ")}\n`);
          }
        }
      }

      const turnEvents = events.items.filter((entry) => entry.turnId === turn.turnId);
      if (turnEvents.length > 0) {
        lines.push("\n**执行步骤**\n");
        for (const entry of turnEvents) {
          lines.push(`- ${entry.step} · ${entry.status}${entry.durationMs === null ? "" : ` · ${entry.durationMs}ms`}\n`);
          if (entry.input) lines.push(`  - 输入：${clip(entry.input, traceBudget).replace(/\n/g, " ")}\n`);
          if (entry.output) lines.push(`  - 输出：${clip(entry.output, traceBudget).replace(/\n/g, " ")}\n`);
          if (entry.errorDetail) lines.push(`  - 错误：${clip(entry.errorDetail, traceBudget).replace(/\n/g, " ")}\n`);
        }
      }
    });

    const markdown = lines.join("");
    if (Buffer.byteLength(markdown) <= maxExportBytes || budget <= 256) {
      return {
        filename: `feedback-${feedback.conversationId.slice(0, 8) || "global"}-${feedback.id.slice(0, 8)}.md`,
        body: Buffer.from(markdown),
        truncated,
      };
    }
    budget = Math.max(256, Math.floor(budget / 2));
  }
}
