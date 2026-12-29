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

describe("conversation interjection fallback", () => {
  let store: AppStore;
  let app: ReturnType<typeof Fastify>;
  let user: AuthUser;
  let enqueueFollowUp: ReturnType<typeof vi.fn>;
  let interject: ReturnType<typeof vi.fn>;

  afterEach(async () => {
    await app?.close();
    store?.close();
  });

  async function setup(interjectImpl: () => Promise<string>) {
    store = await AppStore.open(":memory:");
    // 发送消息要求已选择模型；落库一个带 key 的供应商/模型。
    const provider = store.createModelProvider({ name: "Test", baseUrl: "https://model.example/v1", apiKey: "k" });
    store.createProviderModel(provider.id, { name: "test", contextWindow: 131_072, maxOutputTokens: 4096 });
    user = store.upsertUser({
      gitlabUserId: 42, username: "dev", name: "Dev", avatarUrl: "",
      accessToken: "access", refreshToken: "refresh", expiresAt: 123_456,
    }, createTokenCipher("test-secret"));
    const created = store.createConversation({
      ownerUserId: user.id, projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    enqueueFollowUp = vi.fn(() => ({ id: "queue-1" }));
    interject = vi.fn(interjectImpl);
    app = Fastify();
    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    app.addHook("onRequest", async (request) => setCurrentUser(request, user));
    const ctx = {
      store,
      config: {
        agent: { uploadMaxPerMessage: 10, responseLanguage: "en" },
        gitlab: { baseUrl: "https://gitlab.example.com" },
        storage: { root: "/tmp/corvex-interject-test" },
      },
      skills: { getCached: () => undefined },
      hooks: createCorvexHooks(),
      gitlabForRequest: () => ({ getBranch: async () => ({ commit: { id: "b".repeat(40) } }) }),
      startConversationTurn: vi.fn(),
      conversations: {
        activeTurnId: () => created.turnId,
        interject,
        enqueueFollowUp,
      },
    } as unknown as OpsContext;
    app.register((scope) => registerConversationRoutes(scope, ctx));
    await app.ready();
    return created;
  }

  it("queues the message when the steer channel is unavailable", async () => {
    const created = await setup(async () => "unavailable");
    const reply = await app.inject({
      method: "POST",
      url: `/api/ops/conversations/${created.conversationId}/messages`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ message: "supplement", delivery: "steer" }),
    });
    expect(reply.statusCode).toBe(202);
    expect(reply.json()).toMatchObject({ delivery: "queued" });
    expect(enqueueFollowUp).toHaveBeenCalledWith(created.conversationId, "supplement");
  });

  it("returns a distinguishable 409 when the turn settles before the interjection is persisted", async () => {
    const created = await setup(async () => "steer");
    // 模拟轮次已落终态、但 running 表尚未清理：插话通道送达后持久化会失败。
    store.claimConversationTurn(created.turnId);
    store.failConversationTurn(created.turnId, "failed", "turn ended");
    const reply = await app.inject({
      method: "POST",
      url: `/api/ops/conversations/${created.conversationId}/messages`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ message: "supplement" }),
    });
    expect(reply.statusCode).toBe(409);
    expect(reply.json()).toEqual({ error: "conversation turn is not writable" });
  });
});
