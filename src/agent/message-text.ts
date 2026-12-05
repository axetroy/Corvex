/**
 * 消息 content 的纯文本提取：上下文快照、压缩观察与流式桥接共用同一套规则，
 * 避免每个扩展各写一份 parts 遍历（历史上曾有 5 处近似实现，改一处容易漏掉别处）。
 */

/** 通用 content → 文本的选项；两种消息来源对 thinking 与嵌套 content 的处理不同。 */
export interface MessageTextOptions {
  /** 是否把未被安全过滤遮蔽的 thinking 片段也计入（上下文快照需要，展示正文不需要）。 */
  includeThinking?: boolean;
  /** 是否回退读取片段上的 content 字段（部分工具结果把正文嵌在 content 里）。 */
  nestedContent?: boolean;
}

/**
 * 从 content 里提取文本，片段之间用换行连接。
 * content 已是字符串时原样返回；无法识别的结构返回空串。
 */
export function messageContentText(content: unknown, options: MessageTextOptions = {}): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const item = part as Record<string, unknown>;
    if (item.type === "text" && typeof item.text === "string") parts.push(item.text);
    else if (options.includeThinking && item.type === "thinking" &&
      item.redacted !== true && typeof item.thinking === "string") {
      parts.push(item.thinking);
    } else if (options.nestedContent && typeof item.content === "string") {
      parts.push(item.content);
    }
  }
  return parts.join("\n");
}

/** 把一组消息的内容展平成纯文本（不做截断与脱敏，调用方负责）。 */
export function messagesToText(
  messages: readonly unknown[],
  options: MessageTextOptions = {},
): string {
  return messages.flatMap((message) => {
    if (!message || typeof message !== "object") return [];
    const content = (message as Record<string, unknown>).content;
    const text = messageContentText(content, options);
    // 字符串 content 即使是空串也保留一段，保持既有拼接结果不变。
    return text === "" && typeof content !== "string" ? [] : [text];
  }).join("\n");
}

/**
 * 助手消息的正文：只取 text 片段并按顺序直接拼接。
 * 流式展示需要还原原始字符序列，片段之间不能插入换行。
 */
export function assistantContentText(message: { content?: unknown }): string {
  if (!Array.isArray(message.content)) return "";
  return message.content.flatMap((part) => {
    if (!part || typeof part !== "object") return [];
    const item = part as Record<string, unknown>;
    return item.type === "text" && typeof item.text === "string" ? [item.text] : [];
  }).join("");
}

/** 助手消息的思考文本：跳过被安全过滤遮蔽的片段，同样按顺序直接拼接。 */
export function assistantThinkingText(message: { content?: unknown }): string {
  if (!Array.isArray(message.content)) return "";
  return message.content.flatMap((part) => {
    if (!part || typeof part !== "object") return [];
    const item = part as Record<string, unknown>;
    return item.type === "thinking" && item.redacted !== true && typeof item.thinking === "string"
      ? [item.thinking]
      : [];
  }).join("");
}
