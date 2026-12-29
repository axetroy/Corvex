// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import type { NudgeDecision } from "acp-kernel";
import {
  AcpContextEngine, createAcpExtension, fromCoreMessages, toCoreMessages,
} from "../../src/agent/context-engine/acp/index.js";

function nudge(shouldInject: boolean): NudgeDecision {
  return {
    shouldInject,
    reason: "test",
    compressibleRanges: [],
    protectedRanges: [],
    contextUsage: 0.1,
    tier: null,
    breakdown: { usage: 0.1, growth: 0, growthReference: 0, effectiveThreshold: 1, nudgeGrowthTokens: 1, growthFloor: 1, hasPendingNudge: 0, overLimit: 0, emergencyOverride: 0, pendingT1: 0, pendingT2: 0, pendingT3: 0, maxPending: 0 },
  } as unknown as NudgeDecision;
}

describe("ACP context engine adapter", () => {
  it("maps Pi messages to core messages and back", () => {
    const messages = [
      { role: "system", content: "system prompt", timestamp: 1 },
      { role: "user", content: "please fix it", timestamp: 2 },
      {
        role: "assistant", api: "openai-completions", provider: "p", model: "m", usage: {}, stopReason: "stop",
        content: [
          { type: "text", text: "working on it" },
          { type: "toolCall", id: "call-1", name: "read_file", arguments: { path: "a.ts" } },
        ],
        timestamp: 3,
      },
      { role: "toolResult", toolCallId: "call-1", toolName: "read_file", content: [{ type: "text", text: "file body" }], isError: false, timestamp: 4 },
    ];
    const mapped = toCoreMessages(messages);
    expect(mapped.core.map((item) => item.role)).toEqual(["system", "user", "assistant", "assistant", "tool"]);
    expect(mapped.core.at(-1)?.toolCallId).toBe("call-1");

    const rebuilt = fromCoreMessages(mapped.originals, mapped.core, undefined) as Array<Record<string, unknown>>;
    expect(rebuilt).toHaveLength(4);
    expect(rebuilt[0]).toBe(messages[0]);
    expect(rebuilt[1]).toMatchObject({ content: "please fix it" });
    expect(rebuilt[2]).toMatchObject({ content: messages[2].content });
  });

  it("supports plain-string history and an explicit token count", async () => {
    const messages = [
      { role: "user", content: "question", timestamp: 1 },
      { role: "assistant", content: "answer", timestamp: 2 },
    ];
    const mapped = toCoreMessages(messages);
    expect(mapped.core.map((item) => item.contentType)).toEqual(["text", "text"]);
    const engine = new AcpContextEngine({ conversationId: "conv-string", model: "m", contextWindow: 100_000 });
    const rebuilt = await engine.transform(messages, 1_000) as Array<Record<string, unknown>>;
    expect(rebuilt).toHaveLength(2);
    expect(String((rebuilt[1] as Record<string, unknown>).content)).toContain("answer");
  });

  it("drops folded messages and injects a nudge only when requested", () => {
    const originals = [
      { role: "user", content: "first", timestamp: 1 },
      { role: "user", content: "second", timestamp: 2 },
    ];
    const mapped = toCoreMessages(originals);
    const kept = mapped.core.slice(1);
    const without = fromCoreMessages(mapped.originals, kept, nudge(false)) as Array<Record<string, unknown>>;
    expect(without).toHaveLength(1);
    expect(without[0]?.content).toBe("second");

    const withNudge = fromCoreMessages(mapped.originals, mapped.core, nudge(true)) as Array<Record<string, unknown>>;
    expect(withNudge).toHaveLength(3);
    expect(withNudge.at(-1)?.role).toBe("user");
  });

  it("persists state and fails open when stored state is corrupt", async () => {
    const saved = new Map<string, { state: string; contentStore: string }>();
    const onNotice = vi.fn();
    const engine = new AcpContextEngine({
      conversationId: "conv-1",
      model: "m",
      contextWindow: 100_000,
      persist: {
        load: (id) => saved.get(id),
        save: (id, state, contentStore) => { saved.set(id, { state, contentStore }); },
      },
      onNotice,
    });
    await engine.transform([
      { role: "user", content: "hello world", timestamp: 1 },
      { role: "assistant", api: "openai-completions", provider: "p", model: "m", usage: {}, stopReason: "stop", content: [{ type: "text", text: "answer" }], timestamp: 2 },
    ]);
    expect(saved.has("conv-1")).toBe(true);
    expect(saved.get("conv-1")?.state).toContain("blocks");

    saved.set("conv-1", { state: "{broken", contentStore: "{broken" });
    const recovered = new AcpContextEngine({
      conversationId: "conv-1",
      model: "m",
      contextWindow: 100_000,
      persist: { load: (id) => saved.get(id), save: () => {} },
    });
    expect(await recovered.transform([{ role: "user", content: "still works", timestamp: 3 }])).toHaveLength(1);
  });

  it("binds state to model and window and can rebuild from copied history", async () => {
    const loads: unknown[][] = [];
    const saves: unknown[][] = [];
    const port = {
      load: (...args: unknown[]) => { loads.push(args); return undefined; },
      save: (...args: unknown[]) => { saves.push(args); },
    };
    const engine = new AcpContextEngine({
      conversationId: "conv-fork", model: "gpt-x", contextWindow: 64_000, persist: port,
    });
    const history = [{ role: "user", content: "copied history", timestamp: 1 }];
    await engine.rebuild(history, 100);
    await engine.transform(history, 100);
    expect(loads[0]).toEqual(["conv-fork", "gpt-x", 64_000]);
    expect(saves.at(-1)).toEqual([
      "conv-fork", expect.any(String), expect.any(String), "gpt-x", 64_000, expect.any(String),
    ]);
    expect(JSON.parse(String(saves.at(-1)?.at(-1)))).toMatchObject({ activeBlocks: expect.any(Number) });
  });

  it("hands folded summaries to the compaction boundary callback", async () => {
    const engine = new AcpContextEngine({ conversationId: "conv-summary", model: "m", contextWindow: 100_000 });
    await engine.transform(
      Array.from({ length: 7 }, (_, index) => ({
        role: "user", content: `x${index}`.repeat(3_000), timestamp: index,
      })),
    );
    const emitted: Array<{ summary: string; tokens: number }> = [];
    const registered: Array<{ name: string; execute: (...args: unknown[]) => Promise<unknown> }> = [];
    const pi = { registerTool: (tool: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) => registered.push(tool) };
    createAcpExtension(engine, (summary, tokens) => { emitted.push({ summary, tokens }); })(
      pi as never,
    );
    const compress = registered.find((tool) => tool.name === "compress")!;
    await compress.execute("call-1", {
      startRef: "m00001", endRef: "m00002",
      summary: "the agent refactored the parser and verified all tests pass".repeat(2),
    });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.summary).toContain("refactored the parser");
    expect(engine.takeSummary()).toBeUndefined();
  });

  /** 构造足以让内核推荐折叠的会话：字符量决定可折叠区间，token 数由调用方指定。 */
  function conversationForFold(): Array<{ role: string; content: string; timestamp: number }> {
    return Array.from({ length: 14 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `step ${index} ${"the agent inspected files and recorded findings. ".repeat(80)}`,
      timestamp: index,
    }));
  }

  it("does not force a fold before the model has skipped a nudge", async () => {
    const engine = new AcpContextEngine({ conversationId: "conv-force-1", model: "m", contextWindow: 20_000 });
    // 0.8 越过内核的 nudge 上限比例，本轮会注入提示但还没有被忽略。
    await engine.transform(conversationForFold(), 16_000);
    expect(await engine.forceFoldPlan()).toBeUndefined();
  });

  it("offers a host-fold plan with the exact range text after a nudge was ignored", async () => {
    const engine = new AcpContextEngine({ conversationId: "conv-force-2", model: "m", contextWindow: 20_000 });
    const messages = conversationForFold();
    await engine.transform(messages, 16_000);
    // 下一轮请求开始时，上一轮的提示仍在待处理状态，说明模型没有折叠。
    await engine.transform(messages, 16_000);
    const plan = await engine.forceFoldPlan();
    expect(plan).toBeDefined();
    expect(plan!.startRef).toMatch(/^m\d{5}$/);
    expect(plan!.endRef).toMatch(/^m\d{5}$/);
    expect(plan!.tokens).toBeGreaterThan(0);
    expect(plan!.text).toContain("inspected files");
  });

  it("stops offering a host fold once the plan is applied", async () => {
    const engine = new AcpContextEngine({ conversationId: "conv-force-3", model: "m", contextWindow: 20_000 });
    const messages = conversationForFold();
    await engine.transform(messages, 16_000);
    await engine.transform(messages, 16_000);
    const plan = (await engine.forceFoldPlan())!;
    const applied = await engine.compress([{
      startRef: plan.startRef, endRef: plan.endRef,
      summary: "the agent inspected the repository and recorded its findings before continuing",
    }]);
    expect(applied.blocksCreated).toBeGreaterThan(0);
    // 折叠清空了待处理标记：下一轮即使再次注入提示，也不算「被忽略」。
    await engine.transform(messages, 16_000);
    expect(await engine.forceFoldPlan()).toBeUndefined();
  });

  it("forces a fold when the window is nearly exhausted even without a pending nudge", async () => {
    const engine = new AcpContextEngine({ conversationId: "conv-force-4", model: "m", contextWindow: 100_000 });
    // 0.96 越过兜底阈值；此时还没有任何被忽略的提示。
    await engine.transform(conversationForFold(), 96_000);
    const plan = await engine.forceFoldPlan();
    expect(plan).toBeDefined();
    expect(plan!.text).toContain("inspected files");
  });

  it("redacts credentials in model-written summaries before storing them", async () => {
    const engine = new AcpContextEngine({ conversationId: "conv-2", model: "m", contextWindow: 100_000 });
    await engine.transform(
      Array.from({ length: 7 }, (_, index) => ({
        role: "user", content: `x${index}`.repeat(3_000), timestamp: index,
      })),
    );
    const result = await engine.compress([{
      startRef: "m00001", endRef: "m00002",
      summary: `token=abc123 ${"the agent changed the login flow and verified it".repeat(3)}`,
    }]);
    expect(result, JSON.stringify(result)).toMatchObject({ blocksCreated: 1 });
    expect(await engine.decompress("b1")).not.toContain("abc123");
  });
});
