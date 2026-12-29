// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import {
  buildContextSnapshotData,
  createContextExtension,
  type ContextExtensionEvent,
} from "../../../src/agent/extensions/context/index.js";
import { ConversationRunner } from "../../../src/app/conversation-runner.js";
import { callAsyncHook, createCorvexHooks } from "../../../src/app/hooks.js";
import type { CorvexConfig } from "../../../src/config/config.js";
import { AppStore } from "../../../src/store.js";

const counter = (tokens: number | undefined = 1200) => ({
  available: tokens !== undefined,
  count: vi.fn(async () => tokens),
});

function message(role: string, text: string, extra: Record<string, unknown> = {}) {
  return { role, content: [{ type: "text", text }], ...extra };
}

async function build(messages: Record<string, unknown>[]) {
  return buildContextSnapshotData(messages, {
    conversationId: "conv-1",
    turnId: "turn-1",
    requestSeq: 1,
    contextWindow: 8000,
    reservedOutput: 1024,
    threshold: 85,
    tokenCounter: counter(),
  });
}

describe("context inspection", () => {
  it("splits messages into categories and counts tokens", async () => {
    const snapshot = await build([
      message("system", "You are Corvex.", { tools: [{ name: "read_file" }] }),
      message("user", "Review the repo"),
      message("assistant", "I will inspect it."),
      message("toolResult", "file contents", { toolName: "read_file" }),
    ]);
    expect(snapshot.breakdown.system).toBeGreaterThan(0);
    expect(snapshot.breakdown.tools).toBeGreaterThan(0);
    expect(snapshot.breakdown.user).toBeGreaterThan(0);
    expect(snapshot.breakdown.assistant).toBeGreaterThan(0);
    expect(snapshot.breakdown.tool).toBeGreaterThan(0);
    expect(snapshot.estimatedTokens).toBe(1200);
    expect(snapshot.items).toHaveLength(5);
  });

  it("brackets the newest items and redacts previews", async () => {
    const snapshot = await build([
      message("user", "token ghp_0123456789abcdef"),
      message("user", "second"),
    ]);
    expect(snapshot.items[0]?.preview).not.toContain("ghp_0123456789abcdef");
    expect(snapshot.truncated).toBe(false);
  });

  it("stores snapshots through the hook wiring", async () => {
    const store = await AppStore.open(":memory:");
    try {
      const created = store.createConversation({
        projectId: 7, projectName: "group/project", targetBranch: "main",
        headSha: "a".repeat(40), actorId: 0, request: "first",
      });
      const hooks = createCorvexHooks();
      const config = {
        storage: { root: "data" },
        gitlab: { baseUrl: "https://gitlab.example.com" },
        agent: { responseLanguage: "en" },
      } as unknown as CorvexConfig;
      new ConversationRunner(config, store, hooks);

      let handler: ((event: { messages: unknown[] }) => Promise<void> | void) | undefined;
      const extension = createContextExtension({
        ids: { conversationId: created.conversationId, turnId: created.turnId },
        contextWindow: 8000,
        reservedOutput: 1024,
        threshold: 85,
        tokenCounter: counter(),
        inspect: {},
        emit: (event) => {
          if (event.type === "snapshot") void callAsyncHook(hooks.contextSnapshot, event.snapshot);
        },
      });
      extension({ on: (name: string, fn: typeof handler) => {
        if (name === "context_with_system") handler = fn;
      } } as never);
      await handler!({ messages: [message("user", "Review the repo")] });

      const snapshots = store.contextSnapshots(created.conversationId);
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0]?.breakdown.user).toBeGreaterThan(0);
      expect(store.contextSnapshot(created.conversationId, snapshots[0]!.requestSeq)?.items).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("falls back to conservative estimation when the provider counter fails", async () => {
    const result = await buildContextSnapshotData([message("user", "你好世界")], {
      conversationId: "conv-1", turnId: "turn-1", requestSeq: 1,
      contextWindow: 8000, reservedOutput: 1024, threshold: null,
      tokenCounter: counter(undefined),
    });
    expect(result.estimatedTokens).toBeGreaterThan(0);
  });

  it("emits one snapshot per request through the extension", async () => {
    const snapshots: number[] = [];
    let handler: ((event: { messages: unknown[] }) => Promise<void> | void) | undefined;
    const pi = {
      on: (name: string, fn: typeof handler) => {
        if (name === "context_with_system") handler = fn;
      },
    };
    const extension = createContextExtension({
      ids: { conversationId: "conv-1", turnId: "turn-1" },
      contextWindow: 8000,
      reservedOutput: 1024,
      threshold: 85,
      tokenCounter: counter(),
      inspect: {},
      emit: (event) => {
        if (event.type === "snapshot") snapshots.push(event.snapshot.requestSeq);
      },
    });
    extension(pi as never);
    expect(handler).toBeDefined();
    await handler!({ messages: [message("user", "hello")] });
    await handler!({ messages: [message("user", "again")] });
    expect(snapshots).toEqual([1, 2]);
  });

  it("skips the snapshot hook entirely when inspection is disabled", async () => {
    const events: ContextExtensionEvent[] = [];
    let registered = 0;
    const extension = createContextExtension({
      ids: { conversationId: "conv-1", turnId: "turn-1" },
      contextWindow: 8000,
      reservedOutput: 1024,
      threshold: null,
      emit: (event) => { events.push(event); },
    });
    extension({ on: () => { registered += 1; } } as never);
    // 只注册压缩相关的三个钩子，不注册 context_with_system。
    expect(registered).toBe(3);
    expect(events).toHaveLength(0);
  });
});
