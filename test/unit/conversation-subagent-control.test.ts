// @ts-nocheck
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CorvexConfig } from "../../src/config/config.js";
import { AppStore } from "../../src/store.js";
import { ConversationRunner } from "../../src/app/conversation-runner.js";
import { createCorvexHooks } from "../../src/app/hooks.js";
import type { SteerChannel } from "../../src/agent/pi.js";

/** 只验证子代理干预的轮次隔离语义：直接注入最小内存状态，不启动真实模型。 */
interface ControlTestView {
  subagentControls: Map<string, {
    turnId: string;
    steer: SteerChannel;
    stopped: boolean;
    stop: () => void;
    note: (text: string) => void;
  }>;
  running: Map<string, { controller: AbortController }>;
  subagentCounts: Map<string, number>;
}

describe("ConversationRunner subagent steer and cancel isolation", () => {
  let directory = "";
  let store: AppStore | undefined;

  afterEach(async () => {
    store?.close();
    store = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("only steers and stops the matching run of the matching turn", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-control-"));
    store = await AppStore.open(join(directory, "state.db"));
    const config = {
      storage: { root: directory },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: {
        subagentMaxConcurrent: 1, subagentMaxDepth: 1, subagentOutputChars: 8_000,
        subagentResultChars: 1_500, subagentPatchChars: 16_000, subagentMaxSteps: 24,
      },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const view = runner as unknown as ControlTestView;

    const sent: string[] = [];
    const noted: string[] = [];
    const stopped: string[] = [];
    const makeSteer = (buffered = false): SteerChannel => ({
      bind: () => undefined,
      send: async (text) => { sent.push(text); return buffered ? "buffered" : "handled"; },
      close: () => [],
      delivered: () => [],
      onStatus: () => undefined,
      markDelivered: () => undefined,
    });
    view.running.set("turn-1", { controller: new AbortController() });
    view.running.set("turn-2", { controller: new AbortController() });
    view.subagentControls.set("run-a", {
      turnId: "turn-1", steer: makeSteer(), stopped: false, stop: () => stopped.push("a"), note: (text) => noted.push(text),
    });
    view.subagentControls.set("run-b", {
      turnId: "turn-2", steer: makeSteer(), stopped: false, stop: () => stopped.push("b"), note: () => undefined,
    });
    view.subagentControls.set("run-c", {
      turnId: "turn-2", steer: makeSteer(true), stopped: false, stop: () => undefined,
      note: (text, buffered) => noted.push(`${buffered ? "buffered:" : ""}${text}`),
    });

    expect(await runner.steerSubagent("turn-2", "run-c", "before ready")).toBe("buffered");
    expect(noted).toEqual(["buffered:before ready"]);
    noted.length = 0;
    sent.length = 0;
    expect(await runner.steerSubagent("turn-1", "run-a", "also check tests")).toBe("steered");
    expect(sent).toEqual(["also check tests"]);
    expect(noted).toEqual(["also check tests"]);

    // 跨轮次投递与停止都被拒绝，父轮控制器不受影响。
    expect(await runner.steerSubagent("turn-2", "run-a", "wrong turn")).toBe("unavailable");
    expect(runner.cancelSubagent("turn-2", "run-a")).toBe(false);
    expect(stopped).toEqual([]);
    expect(view.running.get("turn-1")?.controller.signal.aborted).toBe(false);

    expect(runner.cancelSubagent("turn-1", "run-a")).toBe(true);
    expect(runner.cancelSubagent("turn-1", "run-a")).toBe(false);
    expect(stopped).toEqual(["a"]);
    expect(view.running.get("turn-1")?.controller.signal.aborted).toBe(false);

    // 已结束的轮次即使通道还在也不能干预。
    view.running.delete("turn-1");
    expect(await runner.steerSubagent("turn-1", "run-a", "late")).toBe("unavailable");
    expect(runner.cancelSubagent("turn-1", "run-a")).toBe(false);
  });

  it("starts background subagents without blocking the parent turn", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-bg-"));
    store = await AppStore.open(join(directory, "state.db"));
    const created = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    const config = {
      storage: { root: directory },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: {
        subagentMaxConcurrent: 2, subagentMaxDepth: 1, subagentOutputChars: 8_000,
        subagentResultChars: 1_500, subagentPatchChars: 16_000, subagentMaxSteps: 24,
      },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const runId = "44444444-4444-4444-8444-444444444444";
    let releaseGenerate: () => void = () => undefined;
    const generateGate = new Promise<void>((resolve) => { releaseGenerate = resolve; });
    let generateCompleted = false;
    const hooks = (runner as unknown as {
      subagentHooks: (...args: unknown[]) => { spawn: (input: unknown) => Promise<string> };
    }).subagentHooks(
      {
        turnId: created.turnId, conversationId: created.conversationId, projectId: 7,
        projectName: "group/project", targetBranch: "main", headSha: "a".repeat(40),
        actorId: 0, request: "first", mode: "gitlab", attempt: 1,
        history: [], summary: null, summaryMessageId: null,
      },
      {
        generate: async () => {
          await generateGate;
          generateCompleted = true;
          return { content: "background report", usage: {} };
        },
      },
      { path: directory, projectId: 7, workspaceName: "ws", headSha: "a".repeat(40), submodules: [] },
      new AbortController().signal, "zh-CN", {},
    );
    try {
      // 用可控的生成闸门验证非阻塞，避免慢速 CI 上用墙钟阈值断言引发抖动。
      const reply = await Promise.race([
        hooks.spawn({
          definition: { name: "explore", description: "", systemPrompt: "", allowedTools: [] },
          task: "inspect", runId, depth: 1, background: true,
        }),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("background subagent blocked the parent turn")), 2_000);
        }),
      ]);
      expect(reply).toContain(runId);
      expect(generateCompleted).toBe(false);
    } finally {
      releaseGenerate();
    }
    await vi.waitFor(() => {
      expect(store?.getSubagentRun(runId)?.status).toBe("completed");
    }, { timeout: 5_000 });
    expect(store.listUnnotifiedSubagentResults().some((item) => item.runId === runId)).toBe(true);
  });

  it("enforces the configured per-turn concurrency limit", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-limit-"));
    store = await AppStore.open(join(directory, "state.db"));
    const config = {
      storage: { root: directory },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: {
        subagentMaxConcurrent: 1, subagentMaxDepth: 1, subagentOutputChars: 8_000,
        subagentResultChars: 1_500, subagentPatchChars: 16_000, subagentMaxSteps: 24,
      },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const view = runner as unknown as ControlTestView;
    // 另一轮已经占满额度时，本轮也应能启动自己的子代理。
    view.subagentCounts.set("other-turn", 5);
    view.subagentCounts.set("turn-3", 1);
    const hooks = (runner as unknown as {
      subagentHooks: (...args: unknown[]) => { spawn: (input: unknown) => Promise<string> };
    }).subagentHooks(
      { turnId: "turn-3", conversationId: "c1" },
      { generate: () => { throw new Error("should not be called"); } },
      { path: directory, projectId: 1, workspaceName: "ws", headSha: "a".repeat(40), submodules: [] },
      new AbortController().signal, "zh-CN", {},
    );
    await expect(hooks.spawn({
      definition: { name: "explore", description: "", systemPrompt: "", allowedTools: [] },
      task: "inspect",
      runId: "33333333-3333-4333-8333-333333333333",
      depth: 1,
    })).rejects.toThrow(/limit 1/);
  });

  it("collects only background subagent results owned by the current conversation", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-results-"));
    store = await AppStore.open(join(directory, "state.db"));
    const config = {
      storage: { root: directory },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: {
        subagentMaxConcurrent: 2, subagentMaxDepth: 1, subagentOutputChars: 8_000,
        subagentResultChars: 1_500, subagentPatchChars: 16_000, subagentMaxSteps: 24,
      },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const first = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    const other = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "other",
    });
    const runA = "77777777-7777-4777-8777-777777777777";
    const runB = "88888888-8888-4888-8888-888888888888";
    store.startSubagentRun({
      id: runA, conversationId: first.conversationId, turnId: first.turnId,
      name: "explore", status: "completed", task: "a", result: "first conversation result",
      steps: [], startedAt: "2026-11-30T00:00:00.000Z",
    });
    store.startSubagentRun({
      id: runB, conversationId: other.conversationId, turnId: other.turnId,
      name: "explore", status: "completed", task: "b", result: "other conversation secret",
      steps: [], startedAt: "2026-11-30T00:00:01.000Z",
    });
    const collect = (runner as unknown as {
      collectBackgroundResults(conversationId?: string): Promise<Array<{ jobId: string; stdout: string }>>;
    }).collectBackgroundResults.bind(runner);
    const results = await collect(first.conversationId);
    expect(results.map((item) => item.jobId)).toContain(`subagent:${runA}`);
    expect(results.map((item) => item.jobId)).not.toContain(`subagent:${runB}`);
    expect(results.find((item) => item.jobId === `subagent:${runA}`)?.stdout).toBe("first conversation result");
    expect(store.listUnnotifiedSubagentResults(first.conversationId)).toHaveLength(0);
    expect(store.listUnnotifiedSubagentResults(other.conversationId).map((item) => item.runId)).toEqual([runB]);
  });
});
