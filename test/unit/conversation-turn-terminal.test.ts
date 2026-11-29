import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConversationRunner } from "../../src/app/conversation-runner.js";
import { createCorvexHooks } from "../../src/app/hooks.js";
import type { CorvexConfig } from "../../src/config/config.js";
import type { GitLabClient } from "../../src/gitlab/client.js";
import { AppStore } from "../../src/store.js";

describe("conversation turn terminal state", () => {
  let store: AppStore | undefined;
  let directory = "";

  afterEach(async () => {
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
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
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
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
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
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const publishToGitLabBranch = vi.fn(async () => ({ branch: "fresh", sha: "c".repeat(40), committed: true }));
    const clearConversationChangesRef = vi.fn(async () => undefined);
    const setConversationBaseSha = vi.fn();
    const target = runner as unknown as {
      repo: {
        publishToGitLabBranch: typeof publishToGitLabBranch;
        clearConversationChangesRef: typeof clearConversationChangesRef;
      };
      store: { setConversationBaseSha: typeof setConversationBaseSha };
      gitTools: (...args: unknown[]) => {
        publish: (branch: string, message?: string, newBranch?: string) => Promise<{ branch: string }>;
      };
    };
    target.repo = { publishToGitLabBranch, clearConversationChangesRef } as never;
    target.store = { setConversationBaseSha } as never;
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "fix/xss", {}, undefined, "rebase 后推送",
    );

    await expect(adapter.publish("fix/xss", undefined, "fresh")).resolves.toMatchObject({ branch: "fresh" });
    expect(publishToGitLabBranch).toHaveBeenCalledTimes(1);
    expect(publishToGitLabBranch.mock.calls[0]?.at(-1)).toBe("fresh");
  });

  it("allows publishing to the conversation's bound branch without naming it in the message", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-publish-bound-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const publishToGitLabBranch = vi.fn(async () => ({ branch: "fix/xss", sha: "c".repeat(40) }));
    const clearConversationChangesRef = vi.fn(async () => undefined);
    const setConversationBaseSha = vi.fn();
    const target = runner as unknown as {
      repo: {
        publishToGitLabBranch: typeof publishToGitLabBranch;
        clearConversationChangesRef: typeof clearConversationChangesRef;
      };
      store: { setConversationBaseSha: typeof setConversationBaseSha };
      gitTools: (...args: unknown[]) => { publish: (branch: string) => Promise<unknown> };
    };
    target.repo = { publishToGitLabBranch, clearConversationChangesRef } as never;
    target.store = { setConversationBaseSha } as never;
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "fix/xss", {}, undefined, "推送到远端",
    );

    await expect(adapter.publish("fix/xss")).resolves.toMatchObject({ branch: "fix/xss" });
    expect(publishToGitLabBranch).toHaveBeenCalledTimes(1);
  });

  it("finalizes a successful publish even when the turn signal is aborted", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-publish-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
    } as unknown as CorvexConfig;
    const runner = new ConversationRunner(config, store, createCorvexHooks());
    const clearConversationChangesRef = vi.fn(async () => undefined);
    const publishToGitLabBranch = vi.fn(async () => ({ branch: "feature/x", sha: "c".repeat(40) }));
    const target = runner as unknown as {
      repo: { clearConversationChangesRef: typeof clearConversationChangesRef; publishToGitLabBranch: typeof publishToGitLabBranch };
      gitTools: (...args: unknown[]) => { publish: (branch: string) => Promise<unknown> };
    };
    target.repo = { clearConversationChangesRef, publishToGitLabBranch } as never;
    const controller = new AbortController();
    controller.abort();
    const adapter = target.gitTools(
      { projectId: 7, headSha: "a".repeat(40) }, "conv", "turn", "main", {}, controller.signal, "publish to feature/x",
    );

    await adapter.publish("feature/x");
    expect(clearConversationChangesRef).toHaveBeenCalledWith(7, "conv", undefined);
  });

  it("refreshes worktree origin refs right after git sync", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-sync-"));
    store = await AppStore.open(":memory:");
    const config = {
      storage: { root: directory, database: join(directory, "state.db") },
      gitlab: { baseUrl: "https://gitlab.example.com" },
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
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
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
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
      agent: { responseLanguage: "en", model: "test-model", contextWindow: 131_072 },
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
});
