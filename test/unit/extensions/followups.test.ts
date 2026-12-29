// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { createFollowupsExtension, parseFollowups, type ParsedFollowups } from "../../../src/agent/extensions/followups/index.js";

type Handler = (event: Record<string, unknown>) => void;

function harness(enabled: boolean) {
  let handler: Handler | undefined;
  const results: Array<{ result: ParsedFollowups; source: string }> = [];
  const pi = {
    on: (name: string, fn: Handler) => {
      if (name === "message_end") handler = fn;
      return () => { handler = undefined; };
    },
  } as unknown as ExtensionAPI;
  createFollowupsExtension({ enabled, count: 3, onParsed: (result, source) => results.push({ result, source }) })(pi);
  return { emit: (event: Record<string, unknown>) => handler?.(event), results };
}

const message = (parts: AssistantMessage["content"]): AssistantMessage =>
  ({ role: "assistant", content: parts }) as AssistantMessage;

describe("followups extension", () => {
  it("does nothing when disabled", () => {
    const h = harness(false);
    h.emit({ message: message([{ type: "text", text: "answer" }]) });
    expect(h.results).toEqual([]);
  });

  it("skips messages that contain tool calls", () => {
    const h = harness(true);
    h.emit({ message: message([
      { type: "text", text: "working" },
      { type: "toolCall", id: "t1", name: "read_file", arguments: {} },
    ]) });
    expect(h.results).toEqual([]);
  });

  it("parses the final answer and reports its source", () => {
    const h = harness(true);
    const source = "answer\n<corvex_followups>[\"run tests\",\"check diff\"]</corvex_followups>";
    h.emit({ message: message([{ type: "text", text: source }]) });
    expect(h.results).toHaveLength(1);
    expect(h.results[0]!.source).toBe(source);
    expect(h.results[0]!.result.content).toBe("answer");
    expect(h.results[0]!.result.suggestions).toEqual(["run tests", "check diff"]);
  });
});

describe("parseFollowups", () => {
  it("strips a JSON follow-up block and keeps the clean answer", () => {
    const result = parseFollowups(
      "Here is the answer.\n\n<corvex_followups>\n[\"查看改动\",\"补充测试\"]\n</corvex_followups>",
      3,
    );
    expect(result.content).toBe("Here is the answer.");
    expect(result.suggestions).toEqual(["查看改动", "补充测试"]);
  });

  it("supports one-per-line plain text and trims markdown bullets", () => {
    const result = parseFollowups(
      "答案\n<corvex_followups>\n- 第一种方案\n- 第二种方案\n</corvex_followups>",
      3,
    );
    expect(result.suggestions).toEqual(["第一种方案", "第二种方案"]);
  });

  it("caps count and deduplicates", () => {
    const result = parseFollowups(
      "答案\n<corvex_followups>\n- 一\n- 一\n- 二\n- 三\n- 四\n</corvex_followups>",
      2,
    );
    expect(result.suggestions).toEqual(["一", "二"]);
  });

  it("leaves content untouched when no valid block is present", () => {
    const answer = "普通回答，没有建议。";
    expect(parseFollowups(answer, 3)).toEqual({ content: answer, suggestions: [] });
  });

  it("filters out service-tone questions (agent asking the user for permission)", () => {
    const result = parseFollowups(
      "答案\n<corvex_followups>\n[\"需要我运行测试吗？\",\"要不要查看 MR？\",\"帮你检查 Git 状态吗？\",\"Would you like me to commit?\",\"运行测试验证\"]\n</corvex_followups>",
      5,
    );
    expect(result.suggestions).toEqual(["运行测试验证"]);
  });

  it("does not leak credentials from suggestions", () => {
    const result = parseFollowups(
      "答案\n<corvex_followups>\n[\"token=abc123 这个是什么\"]\n</corvex_followups>",
      3,
    );
    expect(result.suggestions[0]).not.toContain("abc123");
  });
});
