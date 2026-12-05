/** 默认挂载的消息条数；更早的消息按需展开，避免长会话把整段历史留在 DOM 里。 */
export const transcriptWindowSize = 40;

/**
 * 计算需要挂载的消息窗口起始下标（含）。
 *
 * 长会话只渲染最近 limit 条消息；如果截断点落在助手消息上，向前扩展一条，
 * 避免窗口开头只剩半个轮次——用户提问在窗口外、只看到回答。
 * limit 小于等于 0 表示不渲染任何消息。
 */
export function transcriptWindowStart(messages: readonly { role: string }[], limit: number): number {
  if (limit <= 0) return messages.length;
  const start = messages.length - limit;
  if (start <= 0) return 0;
  return messages[start]?.role === "assistant" ? start - 1 : start;
}
