/** 模型用来附带下一步建议的结构化标记；服务端已剥离，流式文本与历史过程条目可能仍带。 */
const followupsBlock = /<corvex_followups>[\s\S]*?<\/corvex_followups>/g;

/**
 * 归一化助手回复用于展示与去重：去掉建议标记、收敛尾部空行并去首尾空白。
 * 流式正文与落库正文只有经过同一归一化，才不会被误判成两条不同回复。
 */
export function normalizeAssistantText(text: string): string {
  return text.replace(followupsBlock, "").replace(/\n{3,}$/g, "\n\n").trim();
}
