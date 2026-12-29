// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  buildContextSnapshot,
  createContextExtension,
  type ContextExtensionEvent,
} from "../../../src/agent/extensions/context/index.js";

function message(role: string, content: unknown): unknown {
  return { role, content };
}

describe("context snapshot", () => {
  it("extracts user text, assistant text and thinking, and drops image/tool-call parts", () => {
    const snapshot = buildContextSnapshot([
      message("user", "what is this repo?"),
      message("assistant", [
        { type: "thinking", thinking: "let me check", redacted: false },
        { type: "thinking", thinking: "[hidden]", redacted: true },
        { type: "text", text: "here" },
        { type: "toolCall", name: "read_file", arguments: {} },
      ]),
      message("toolResult", [{ type: "text", text: "file content" }]),
      message("custom", "ignored role"),
    ], 1234);

    expect(snapshot.tokens).toBe(1234);
    expect(snapshot.messages).toEqual([
      { role: "user", text: "what is this repo?" },
      { role: "assistant", text: "let me check\nhere" },
      { role: "toolResult", text: "file content" },
    ]);
    expect(snapshot.truncated).toBe(false);
  });

  it("keeps the newest messages and marks the snapshot truncated", () => {
    const messages = Array.from({ length: 10 }, (_, index) => message("user", `message ${index}`));
    const snapshot = buildContextSnapshot(messages, undefined, { maxMessages: 3, maxChars: 24 });
    expect(snapshot.messages.length).toBeLessThanOrEqual(3);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.messages.at(-1)?.text).toContain("message 9");
  });

  it("truncates a single oversized message from the older end", () => {
    const snapshot = buildContextSnapshot([message("user", "x".repeat(500))], undefined, {
      maxMessages: 5,
      maxChars: 40,
    });
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages.some((entry) => entry.text.includes("…"))).toBe(true);
  });
});

describe("context extension compaction", () => {
  function fakePi() {
    const handlers = new Map<string, (event: unknown) => unknown>();
    const pi = {
      on: (event: string, callback: (event: unknown) => unknown) => {
        handlers.set(event, callback);
        return () => undefined;
      },
    } as unknown as ExtensionAPI;
    return { pi, handlers };
  }

  const preparation = {
    firstKeptEntryId: "entry-1",
    tokensBefore: 99,
    settings: { reserveTokens: 20 },
    messagesToSummarize: [message("user", "before compaction")],
  };

  function createExtension(overrides: {
    tokenCounter?: { available: boolean; count: (text: string, signal?: AbortSignal) => Promise<number | undefined> };
    summarize?: (event: never, snapshot: never, signal?: AbortSignal) => Promise<unknown>;
  } = {}) {
    const events: ContextExtensionEvent[] = [];
    const factory = createContextExtension({
      ids: { conversationId: "conv-1", turnId: "turn-1" },
      contextWindow: 8000,
      reservedOutput: 1024,
      threshold: 85,
      emit: (event) => { events.push(event); },
      ...overrides,
    } as Parameters<typeof createContextExtension>[0]);
    const { pi, handlers } = fakePi();
    factory(pi);
    return { events, handlers };
  }

  it("captures the messages scheduled for compaction and emits the start notice", async () => {
    const { events, handlers } = createExtension();
    const result = await handlers.get("session_before_compact")?.({ preparation, reason: "threshold" });

    // 没有自定义摘要时交给 SDK 自己压缩。
    expect(result).toBeUndefined();
    const start = events.find((event) => event.type === "compact-start");
    expect(start).toMatchObject({
      id: "context-1",
      trigger: { reason: "threshold", tokens: 99, window: 8000, threshold: 85, reserveTokens: 20 },
      snapshot: { tokens: 99 },
    });
    expect(start).toMatchObject({ snapshot: { messages: [{ role: "user", text: "before compaction" }] } });
  });

  it("reports the provider token count in the trigger", async () => {
    const { events, handlers } = createExtension({ tokenCounter: { available: true, count: async () => 321 } });
    await handlers.get("session_before_compact")?.({
      preparation,
      reason: "threshold",
      signal: new AbortController().signal,
    });
    expect(events.find((event) => event.type === "compact-start"))
      .toMatchObject({ trigger: { tokens: 321 } });
  });

  it("emits compact-failed with the same id and switches to the deterministic summary", async () => {
    const { events, handlers } = createExtension();
    await handlers.get("session_before_compact")?.({ preparation, reason: "threshold" });
    handlers.get("session_compact_failed")?.({ errorMessage: "token cap" });

    expect(events.at(-1)).toMatchObject({ type: "compact-failed", id: "context-1", error: "token cap" });

    const result = await handlers.get("session_before_compact")?.({ preparation, reason: "threshold" }) as
      | { compaction: { summary: string; firstKeptEntryId: string; tokensBefore: number } }
      | undefined;
    expect(result?.compaction).toMatchObject({ firstKeptEntryId: "entry-1", tokensBefore: 99 });
    expect(result?.compaction.summary).toContain("user: before compaction");
    // 失败收尾后事件 id 重新分配，界面上另起一条提示。
    expect(events.filter((event) => event.type === "compact-start").map((event) => event.id))
      .toEqual(["context-1", "context-2"]);
  });

  it("resets after a successful compaction", async () => {
    const { events, handlers } = createExtension();
    handlers.get("session_compact_failed")?.({});
    handlers.get("session_compact")?.({});
    const result = await handlers.get("session_before_compact")?.({ preparation, reason: "threshold" });
    expect(result).toBeUndefined();
    expect(events.filter((event) => event.type === "compact-start").at(-1)).toMatchObject({ id: "context-2" });
  });

  it("takes event ids from the host generator so notices and events share one id", async () => {
    let seq = 0;
    const events: ContextExtensionEvent[] = [];
    const factory = createContextExtension({
      ids: { conversationId: "conv-1", turnId: "turn-1" },
      contextWindow: 8000,
      reservedOutput: 1024,
      threshold: 85,
      nextId: () => `host-${++seq}`,
      emit: (event) => { events.push(event); },
    });
    const { pi, handlers } = fakePi();
    factory(pi);
    await handlers.get("session_before_compact")?.({ preparation, reason: "overflow" });
    handlers.get("session_compact_failed")?.({ errorMessage: "boom" });
    expect(events.filter((event) => event.type === "compact-start" || event.type === "compact-failed")
      .map((event) => event.id)).toEqual(["host-1", "host-1"]);
  });

  it("prefers the supplied summarizer and reports its failures as an event", async () => {
    const summarize = vi.fn(async () => ({
      summary: "domain summary",
      firstKeptEntryId: "entry-1",
      tokensBefore: 99,
      estimatedTokensAfter: 12,
    }));
    const { handlers } = createExtension({
      summarize: summarize as unknown as (event: never, snapshot: never, signal?: AbortSignal) => Promise<unknown>,
    });
    handlers.get("session_compact_failed")?.({ errorMessage: "first failure" });
    const result = await handlers.get("session_before_compact")?.({
      preparation,
      reason: "threshold",
      signal: new AbortController().signal,
    }) as { compaction?: { summary: string } } | undefined;
    expect(summarize).toHaveBeenCalledOnce();
    expect(result?.compaction?.summary).toBe("domain summary");

    // 摘要抛错时发事件而不是中断压缩流程。
    const failing = createExtension({
      summarize: (async () => { throw new Error("summary blew up"); }) as unknown as
        (event: never, snapshot: never, signal?: AbortSignal) => Promise<unknown>,
    });
    const failingResult = await failing.handlers.get("session_before_compact")?.({
      preparation,
      reason: "threshold",
      signal: new AbortController().signal,
    });
    expect(failingResult).toBeUndefined();
    expect(failing.events.at(-1)).toMatchObject({ type: "summarize-failed" });
  });
});
