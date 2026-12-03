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
  let addConversationMessage: ReturnType<typeof vi.fn>;

  afterEach(async () => {
    await app?.close();
    store?.close();
  });

  it("queues the message when the steer channel is unavailable", async () => {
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
    interject = vi.fn(async () => "unavailable");
    addConversationMessage = vi.fn();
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

    const reply = await app.inject({
      method: "POST",
      url: `/api/ops/conversations/${created.conversationId}/messages`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ message: "supplement", delivery: "steer" }),
    });
    expect(reply.statusCode).toBe(202);
    expect(reply.json()).toMatchObject({ delivery: "queued" });
    expect(enqueueFollowUp).toHaveBeenCalledWith(created.conversationId, "supplement");
    expect(addConversationMessage).not.toHaveBeenCalled();
  });
});
