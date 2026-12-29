// @ts-nocheck
import { describe, expect, it } from "vitest";
import {
  assistantContentText,
  assistantThinkingText,
  messageContentText,
  messagesToText,
} from "../../src/agent/message-text.js";

describe("消息文本提取", () => {
  it("字符串 content 原样返回，未知结构返回空串", () => {
    expect(messageContentText("plain")).toBe("plain");
    expect(messageContentText(undefined)).toBe("");
    expect(messageContentText({ content: "x" })).toBe("");
  });

  it("text 片段按换行拼接，忽略非文本片段", () => {
    const content = [
      { type: "text", text: "first" },
      { type: "image", data: "xxx" },
      { type: "text", text: "second" },
    ];
    expect(messageContentText(content)).toBe("first\nsecond");
  });

  it("默认不计入 thinking，开启后才包含未遮蔽的思考", () => {
    const content = [
      { type: "thinking", thinking: "consider" },
      { type: "thinking", thinking: "hidden", redacted: true },
      { type: "text", text: "answer" },
    ];
    expect(messageContentText(content)).toBe("answer");
    expect(messageContentText(content, { includeThinking: true })).toBe("consider\nanswer");
  });

  it("可选回退读取片段内嵌的 content 字段", () => {
    const content = [{ type: "toolResult", content: "nested" }];
    expect(messageContentText(content)).toBe("");
    expect(messageContentText(content, { nestedContent: true })).toBe("nested");
  });

  it("消息列表展平时跳过空内容", () => {
    const messages = [
      { role: "user", content: "hi" },
      { role: "assistant", content: [] },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
      null,
    ];
    expect(messagesToText(messages)).toBe("hi\nhello");
  });

  it("助手正文与思考按顺序直接拼接，不插入分隔符", () => {
    const message = {
      content: [
        { type: "text", text: "a" },
        { type: "thinking", thinking: "why" },
        { type: "text", text: "b" },
        { type: "thinking", thinking: "secret", redacted: true },
      ],
    };
    expect(assistantContentText(message)).toBe("ab");
    expect(assistantThinkingText(message)).toBe("why");
    expect(assistantContentText({ content: "plain" })).toBe("");
  });
});
