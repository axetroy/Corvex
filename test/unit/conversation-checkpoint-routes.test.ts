// @ts-nocheck
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "../../src/app/auth/model.js";
import { setCurrentUser } from "../../src/app/auth/context.js";
import { createCorvexHooks } from "../../src/app/hooks.js";
import type { OpsContext } from "../../src/app/http/context.js";
import { registerConversationRoutes } from "../../src/app/http/ops/conversations.js";
import { AppStore } from "../../src/store.js";
import { createTokenCipher } from "../../src/tokens.js";

describe("conversation checkpoint routes", () => {
  let store: AppStore;
  let app: ReturnType<typeof Fastify>;
  let user: AuthUser;
  let checkpoint: { sha: string; parentSha: string; paths: string[] };
  let getTurnCheckpoint: ReturnType<typeof vi.fn>;
  let restoreCheckpoint: ReturnType<typeof vi.fn>;
  let forkCheckpoint: ReturnType<typeof vi.fn>;
  let startConversationTurn: ReturnType<typeof vi.fn>;

  afterEach(async () => {
    await app?.close();
    store?.close();
  });

  async function setup() {
    store = await AppStore.open(":memory:");
    user = store.upsertUser({
      gitlabUserId: 42, username: "dev", name: "Dev", avatarUrl: "",
      accessToken: "access", refreshToken: "refresh", expiresAt: 123_456,
    }, createTokenCipher("test-secret"));
    const created = store.createConversation({
      ownerUserId: user.id, projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    // 会话创建/派生要求已选择模型；落库一个带 key 的供应商/模型。
    const provider = store.createModelProvider({ name: "Test", baseUrl: "https://model.example/v1", apiKey: "k" });
    store.createProviderModel(provider.id, { name: "test", contextWindow: 131_072, maxOutputTokens: 4096 });
    checkpoint = { sha: "c".repeat(40), parentSha: "d".repeat(40), paths: ["a.txt"] };
    getTurnCheckpoint = vi.fn(async () => checkpoint);
    restoreCheckpoint = vi.fn(async () => checkpoint);
    forkCheckpoint = vi.fn(async () => undefined);
    startConversationTurn = vi.fn();
    app = Fastify();
    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    app.addHook("onRequest", async (request) => setCurrentUser(request, user));
    const ctx = {
      store,
      config: {
        agent: { uploadMaxPerMessage: 10, responseLanguage: "en" },
        gitlab: { baseUrl: "https://gitlab.example.com" },
        storage: { root: "/tmp/corvex-fork-test" },
      },
      skills: { getCached: () => undefined },
      hooks: createCorvexHooks(),
      gitlabForRequest: () => ({
        getProject: async () => ({ path_with_namespace: "group/project", name: "project" }),
        getBranch: async () => ({ commit: { id: "b".repeat(40) } }),
      }),
      startConversationTurn,
      conversations: { getTurnCheckpoint, restoreCheckpoint, forkCheckpoint },
    } as unknown as OpsContext;
    app.register((scope) => registerConversationRoutes(scope, ctx));
    await app.ready();
    return created;
  }

  const json = (payload: unknown) => ({
    method: "POST" as const,
    headers: { "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });

  it("reads a turn checkpoint and requires confirmation to restore", async () => {
    const { conversationId, turnId } = await setup();
    const read = await app.inject({
      method: "GET",
      url: `/api/ops/conversations/${conversationId}/turns/${turnId}/checkpoint`,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(checkpoint);

    const unconfirmed = await app.inject({
      url: `/api/ops/conversations/${conversationId}/turns/${turnId}/restore`,
      ...json({}),
    });
    expect(unconfirmed.statusCode).toBe(400);
    const restored = await app.inject({
      url: `/api/ops/conversations/${conversationId}/turns/${turnId}/restore`,
      ...json({ confirm: true }),
    });
    expect(restored.statusCode).toBe(200);
    expect(restoreCheckpoint).toHaveBeenCalledTimes(1);
  });

  it("forks a new conversation based on the checkpoint parent", async () => {
    const { conversationId, turnId } = await setup();
    const response = await app.inject({
      url: `/api/ops/conversations/${conversationId}/turns/${turnId}/fork`,
      ...json({ message: "从这个检查点继续" }),
    });
    expect(response.statusCode).toBe(202);
    const created = response.json() as { conversationId: string };
    expect(forkCheckpoint).toHaveBeenCalledWith(
      expect.objectContaining({ id: conversationId }), created.conversationId, checkpoint.sha, checkpoint.parentSha,
    );
    expect(store.getConversation(created.conversationId)?.baseSha).toBe(checkpoint.parentSha);
    expect(store.getConversation(conversationId)?.baseSha).toBe("a".repeat(40));
    expect(startConversationTurn).toHaveBeenCalledTimes(1);
  });

  it("rejects forks from a conversation owned by another user", async () => {
    const { conversationId, turnId } = await setup();
    user = undefined as unknown as AuthUser;
    const response = await app.inject({
      url: `/api/ops/conversations/${conversationId}/turns/${turnId}/fork`,
      ...json({ message: "hi" }),
    });
    expect(response.statusCode).toBe(401);
  });
});
