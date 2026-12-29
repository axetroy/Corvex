// @ts-nocheck
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationRunner } from "../../src/app/conversation-runner.js";
import { createCorvexHooks } from "../../src/app/hooks.js";
import { TimeoutError } from "../../src/agent/timeout.js";
import type { CorvexConfig } from "../../src/config/config.js";
import type { GitLabClient } from "../../src/gitlab/client.js";
import { AppStore } from "../../src/store.js";

describe("conversation turn terminal state", () => {
  let store: AppStore | undefined;
  let directory = "";
  const adoptPublishCommit = vi.fn(async () => undefined);

  afterEach(async () => {
    adoptPublishCommit.mockClear();
    store?.close();
    store = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("fails the turn when a pre-execution hook throws", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-terminal-"));
    store = await AppStore.open(":memory:");
    const created = store.createConversation({
      projectId: 7,
      projectName: "group/project",
      targetBranch: "main",
      headSha: "a".repeat(40),
      actorId: 0,
      request: "Fix the parser",
    });
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const hooks = createCorvexHooks();
    hooks.conversationBeforeTurn.tap("test-failure", () => {
      throw new Error("hook exploded");
    });
    const runner = new ConversationRunner(config, store, hooks);
    const gitlab = {} as unknown as GitLabClient;

    await expect(runner.runTurn(created.turnId, new AbortController().signal, gitlab, "en", false)).resolves.toBe(true);
    expect(store.getConversationTurn(created.conversationId, created.turnId)?.status).toBe("failed");
    expect(runner.activeTurnId(created.conversationId)).toBeUndefined();
  });

  it("marks a turn timed_out when a TimeoutError reaches the runner", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-timeout-"));
    store = await AppStore.open(":memory:");
    const created = store.createConversation({
      projectId: 7,
      projectName: "group/project",
      targetBranch: "main",
      headSha: "a".repeat(40),
      actorId: 0,
      request: "Fix the parser",
    });
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const hooks = createCorvexHooks();
    hooks.conversationBeforeTurn.tap("test-timeout", () => {
      throw new TimeoutError("model response stall", 800, "No model output for 1s; the turn was aborted");
    });
    const runner = new ConversationRunner(config, store, hooks);
    const gitlab = {} as unknown as GitLabClient;

    // PiAgent 的请求空闲超时与无响应看门狗都上抛 TimeoutError，Runner 必须落到 timed_out 终态。
    await expect(runner.runTurn(created.turnId, new AbortController().signal, gitlab, "en", false)).resolves.toBe(true);
    expect(store.getConversationTurn(created.conversationId, created.turnId)?.status).toBe("timed_out");
    expect(runner.activeTurnId(created.conversationId)).toBeUndefined();
  });

  it("swallows summary persistence failures so a completed turn is not failed afterwards", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-summary-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072, summaryEnabled: true },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const saveSummary = vi.spyOn(store, "saveConversationSummary").mockImplementation(() => {
      throw new Error("disk full");
    });
    const turn = {
      conversationId: "conversation-1",
      summary: null,
      summaryMessageId: null,
      history: [],
    };
    const dropped = [{ id: "message-1", role: "user" as const, content: "old content" }];
    const updateSummary = (runner as unknown as {
      updateSummary: (
        turn: unknown, dropped: unknown, path: string, signal: AbortSignal, language: string,
        compactionSummary?: string,
      ) => Promise<void>;
    }).updateSummary.bind(runner);

    // 摘要失败不能被抛到 execute 的外层 catch：那里会把已完成轮次改判 failed，
    // 并用已被 done 清空的 streamSnapshots 覆盖刚落库的过程轨迹。
    await expect(updateSummary(
      turn, dropped, directory, new AbortController().signal, "en", "compacted",
    )).resolves.toBeUndefined();
    expect(saveSummary).toHaveBeenCalled();
  });

  it("does not claim a turn whose abort signal is already set", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-aborted-"));
    store = await AppStore.open(":memory:");
    const created = store.createConversation({
      projectId: 7,
      projectName: "group/project",
      targetBranch: "main",
      headSha: "a".repeat(40),
      actorId: 0,
      request: "Fix the parser",
    });
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const controller = new AbortController();
    controller.abort();

    await expect(runner.runTurn(
      created.turnId, controller.signal, {} as unknown as GitLabClient, "en", false,
    )).resolves.toBe(false);
    expect(store.getConversationTurn(created.conversationId, created.turnId)?.status).toBe("queued");
  });

  it("passes newBranch through publish so rebased work goes to a fresh branch", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-publish-new-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const pushBranchToGitLab = vi.fn(async () => ({ branch: "fresh", sha: "c".repeat(40) }));
    const clearConversationChangesRef = vi.fn(async () => undefined);
    const saveConversationChanges = vi.fn(async () => undefined);
    const ensurePublishCommit = vi.fn(async () => "b".repeat(40));
    const setConversationBaseSha = vi.fn();
    const target = runner as unknown as {
      repo: {
        pushBranchToGitLab: typeof pushBranchToGitLab;
        clearConversationChangesRef: typeof clearConversationChangesRef;
        saveConversationChanges: typeof saveConversationChanges;
      };
      store: { setConversationBaseSha: typeof setConversationBaseSha };
      ensurePublishCommit: typeof ensurePublishCommit;
      gitTools: (...args: unknown[]) => {
        push: (branch: string, sha?: string, newBranch?: string) => Promise<{ branch: string }>;
      };
    };
    target.repo = { pushBranchToGitLab, clearConversationChangesRef, saveConversationChanges, adoptPublishCommit } as never;
    target.store = { setConversationBaseSha } as never;
    target.ensurePublishCommit = ensurePublishCommit;
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "fix/xss", {}, undefined, "rebase 后推送",
    );

    await expect(adapter.push("fix/xss", undefined, "fresh")).resolves.toMatchObject({ branch: "fresh" });
    expect(pushBranchToGitLab).toHaveBeenCalledTimes(1);
    expect(pushBranchToGitLab.mock.calls[0]?.at(-1)).toBe("fresh");
  });

  it("allows publishing to the conversation's bound branch without naming it in the message", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-publish-bound-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const pushBranchToGitLab = vi.fn(async () => ({ branch: "fix/xss", sha: "c".repeat(40) }));
    const clearConversationChangesRef = vi.fn(async () => undefined);
    const saveConversationChanges = vi.fn(async () => undefined);
    const ensurePublishCommit = vi.fn(async () => "b".repeat(40));
    const setConversationBaseSha = vi.fn();
    const target = runner as unknown as {
      repo: {
        pushBranchToGitLab: typeof pushBranchToGitLab;
        clearConversationChangesRef: typeof clearConversationChangesRef;
        saveConversationChanges: typeof saveConversationChanges;
      };
      store: { setConversationBaseSha: typeof setConversationBaseSha };
      ensurePublishCommit: typeof ensurePublishCommit;
      gitTools: (...args: unknown[]) => { push: (branch: string) => Promise<unknown> };
    };
    target.repo = { pushBranchToGitLab, clearConversationChangesRef, saveConversationChanges, adoptPublishCommit } as never;
    target.store = { setConversationBaseSha } as never;
    target.ensurePublishCommit = ensurePublishCommit;
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "fix/xss", {}, undefined, "推送到远端",
    );

    await expect(adapter.push("fix/xss")).resolves.toMatchObject({ branch: "fix/xss" });
    expect(pushBranchToGitLab).toHaveBeenCalledTimes(1);
  });

  it("finalizes a successful publish even when the turn signal is aborted", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-publish-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const clearConversationChangesRef = vi.fn(async () => undefined);
    const pushBranchToGitLab = vi.fn(async () => ({ branch: "feature/x", sha: "c".repeat(40) }));
    const saveConversationChanges = vi.fn(async () => undefined);
    const ensurePublishCommit = vi.fn(async () => "b".repeat(40));
    const target = runner as unknown as {
      repo: {
        clearConversationChangesRef: typeof clearConversationChangesRef;
        pushBranchToGitLab: typeof pushBranchToGitLab;
        saveConversationChanges: typeof saveConversationChanges;
      };
      ensurePublishCommit: typeof ensurePublishCommit;
      gitTools: (...args: unknown[]) => { push: (branch: string) => Promise<unknown> };
    };
    target.repo = { clearConversationChangesRef, pushBranchToGitLab, saveConversationChanges, adoptPublishCommit } as never;
    target.ensurePublishCommit = ensurePublishCommit;
    const controller = new AbortController();
    controller.abort();
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "main", {}, controller.signal, "push to feature/x",
    );

    await adapter.push("feature/x");
    expect(clearConversationChangesRef).toHaveBeenCalledWith(7, "conv", undefined);
  });

  it("creates a formal commit with a generated message when git_commit omits one", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-commit-message-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const saveConversationChanges = vi.fn(async () => undefined);
    const getConversationChanges = vi.fn(async () => ({ sha: "b".repeat(40), paths: ["a.ts"] }));
    const getConversationChangeDetails = vi.fn(async () => ({
      sha: "b".repeat(40),
      files: [{ path: "a.ts", status: "M", patch: "+ const a = 1;", truncated: false }],
      truncated: false,
    }));
    const createPublishCommit = vi.fn(async () => ({ sha: "c".repeat(40), paths: ["a.ts"] }));
    const generate = vi.fn(async () => ({ content: "fix(core): generated message" }));
    const target = runner as unknown as {
      repo: {
        saveConversationChanges: typeof saveConversationChanges;
        getConversationChanges: typeof getConversationChanges;
        getConversationChangeDetails: typeof getConversationChangeDetails;
        createPublishCommit: typeof createPublishCommit;
      };
      agent: { generate: typeof generate };
      gitTools: (...args: unknown[]) => { commit: (message?: string) => Promise<unknown> };
    };
    target.repo = {
      saveConversationChanges, getConversationChanges, getConversationChangeDetails, createPublishCommit,
      adoptPublishCommit,
    } as never;
    target.agent = { generate } as never;
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "fix/x", {}, undefined, "fix login redirect",
    );

    await expect(adapter.commit()).resolves.toMatchObject({ sha: "c".repeat(40) });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(createPublishCommit).toHaveBeenCalledWith(7, "conv", "fix(core): generated message", undefined);
  });

  it("refreshes worktree origin refs right after git sync", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-sync-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const syncMirrorFromGitLab = vi.fn(async () => ({ projectId: 7, branches: [] as string[] }));
    const fetchFromMirror = vi.fn(async () => ({ sha: "a".repeat(40), fetched: true }));
    const target = runner as unknown as {
      repo: {
        syncMirrorFromGitLab: typeof syncMirrorFromGitLab;
        fetchFromMirror: typeof fetchFromMirror;
      };
      gitTools: (...args: unknown[]) => { sync: () => Promise<unknown> };
    };
    target.repo = { syncMirrorFromGitLab, fetchFromMirror } as never;
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "main", {}, undefined, "",
    );

    await adapter.sync();
    expect(syncMirrorFromGitLab).toHaveBeenCalledTimes(1);
    expect(fetchFromMirror).toHaveBeenCalledTimes(1);
  });

  it("skips the empty checkpoint when a turn only performed git history operations", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-checkpoint-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const saveConversationChanges = vi.fn(async () => undefined);
    const setConversationTurnCheckpoint = vi.fn(async () => undefined);
    const target = runner as unknown as {
      repo: {
        saveConversationChanges: typeof saveConversationChanges;
        setConversationTurnCheckpoint: typeof setConversationTurnCheckpoint;
      };
      store: { getToolEvidence: (ids: string[]) => Array<{ name: string }> };
      persistChanges: (workspace: unknown, conversationId: string, turnId: string) => Promise<boolean>;
    };
    target.repo = { saveConversationChanges, setConversationTurnCheckpoint } as never;
    target.store = { getToolEvidence: () => [{ name: "git_rebase" }] } as never;

    await expect(target.persistChanges({}, "conv", "turn")).resolves.toBe(true);
    expect(saveConversationChanges).toHaveBeenCalledTimes(1);
    expect(setConversationTurnCheckpoint).not.toHaveBeenCalled();

    // 有文件写入时仍要留检查点。
    target.store = {
      getToolEvidence: () => [{ name: "git_rebase" }, { name: "edit_file" }],
    } as never;
    await expect(target.persistChanges({}, "conv", "turn")).resolves.toBe(true);
    expect(setConversationTurnCheckpoint).toHaveBeenCalledTimes(1);
  });

  it("reports a failed change save instead of silently succeeding", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-save-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const target = runner as unknown as {
      repo: { saveConversationChanges: ReturnType<typeof vi.fn> };
      publishStream: ReturnType<typeof vi.fn>;
      persistChanges: (workspace: unknown, conversationId: string, turnId: string) => Promise<boolean>;
    };
    target.repo.saveConversationChanges = vi.fn().mockRejectedValue(new Error("disk full"));
    target.publishStream = vi.fn();

    await expect(target.persistChanges({}, "conversation-1", "turn-1")).resolves.toBe(false);
    expect(target.publishStream).toHaveBeenCalledWith("turn-1", expect.objectContaining({ type: "context" }));
  });

  it("restoreCheckpoint rejects when a turn is active after the async checkpoint lookup", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-restore-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const target = runner as unknown as {
      repo: { getConversationTurnCheckpoint: ReturnType<typeof vi.fn> };
      running: Map<string, { controller: AbortController; conversationId: string; steer: unknown }>;
    };
    target.repo.getConversationTurnCheckpoint = vi.fn().mockResolvedValue({
      sha: "b".repeat(40), parentSha: "a".repeat(40), paths: [],
    });
    const created = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    const conversation = store.getConversation(created.conversationId)!;
    // 先占用同一会话（模拟正在运行的新消息），再请求还原：还原必须拒绝，避免删掉运行中的轮次。
    target.running.set(conversation.id, {
      controller: new AbortController(), conversationId: conversation.id, steer: {} as unknown,
    });

    await expect(runner.restoreCheckpoint(conversation, created.turnId))
      .rejects.toThrow(/active/);
  });

  it("does not treat a settled turn as active before in-memory cleanup finishes", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-active-"));
    store = await AppStore.open(":memory:");
    const created = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const hooks = createCorvexHooks();
    const runner = new ConversationRunner(config, store, hooks);
    let activeDuringAfterTurn: string | undefined = "not-called";
    let stillInRunningMap = false;
    hooks.conversationAfterTurn.tap("check-active", () => {
      activeDuringAfterTurn = runner.activeTurnId(created.conversationId);
      stillInRunningMap = (runner as unknown as { running: Map<string, unknown> }).running.has(created.turnId);
    });

    await expect(runner.runTurn(created.turnId, new AbortController().signal, {} as GitLabClient, "en", false))
      .resolves.toBe(true);
    // 终态已落库、running 表尚未清理的窗口里，不能再把该轮当作活跃轮次，
    // 否则下一条消息会误走插话通道并收到 409。
    expect(stillInRunningMap).toBe(true);
    expect(activeDuringAfterTurn).toBeUndefined();
  });

  it("compacts consecutive cumulative thinking events in the stream snapshot", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-thinking-snapshot-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const publish = (runner as unknown as {
      publishStream: (turnId: string, event: unknown) => void;
    }).publishStream.bind(runner);
    const turnId = "turn-thinking-1";
    publish(turnId, { type: "thinking", reset: true, text: "" });
    publish(turnId, { type: "thinking", reset: false, text: "第一步" });
    publish(turnId, { type: "thinking", reset: false, text: "第一步第二步" });
    publish(turnId, { type: "thinking", reset: false, text: "第一步第二步", durationMs: 1234 });
    publish(turnId, { type: "thinking", reset: true, text: "" });
    publish(turnId, { type: "thinking", reset: false, text: "第二轮思考" });

    const replayed: Array<{ type: string; reset?: boolean; text?: string; durationMs?: number }> = [];
    runner.subscribeTurn(turnId, (event) => replayed.push(event));

    // 同一轮思考只保留最新累计文本并保留首条 reset；新一轮 reset 另起一条。
    expect(replayed).toEqual([
      { type: "thinking", reset: true, text: "第一步第二步", durationMs: 1234 },
      { type: "thinking", reset: true, text: "第二轮思考" },
    ]);
  });
});
