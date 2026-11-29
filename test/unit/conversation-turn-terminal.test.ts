import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
