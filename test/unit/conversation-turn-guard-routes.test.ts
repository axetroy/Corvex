// @ts-nocheck
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "../../src/app/auth/model.js";
import { setCurrentUser } from "../../src/app/auth/context.js";
import type { OpsContext } from "../../src/app/http/context.js";
import { registerConversationRoutes } from "../../src/app/http/ops/conversations.js";
import { AppStore } from "../../src/store.js";

/**
 * 轮次归属守卫：这些路由只需要确认轮次存在且属于该会话，不应因此把整轮轨迹读出来；
 * 轮次不存在时必须回 404，而不是继续往下走或返回空响应。
 */
describe("轮次归属守卫", () => {
  let app: ReturnType<typeof Fastify>;
  let store: AppStore;
  let user: AuthUser;
  let runner: {
    cancelTurn: ReturnType<typeof vi.fn>;
    cancelExecution: ReturnType<typeof vi.fn>;
    cancelSubagent: ReturnType<typeof vi.fn>;
    steerSubagent: ReturnType<typeof vi.fn>;
    getTurnCheckpoint: ReturnType<typeof vi.fn>;
    restoreCheckpoint: ReturnType<typeof vi.fn>;
  };

  afterEach(async () => {
    await app?.close();
    store?.close();
  });

  async function setup() {
    store = await AppStore.open(":memory:");
    user = {
      id: "user-1", gitlabUserId: 1, username: "alice", name: "Alice", avatarUrl: "",
      accessToken: "", refreshToken: "", tokenExpiresAt: 0, isAdmin: false, disabled: false, lastLoginAt: "",
    };
    runner = {
      cancelTurn: vi.fn(() => false),
      cancelExecution: vi.fn(() => false),
      cancelSubagent: vi.fn(() => false),
      steerSubagent: vi.fn(async () => "unavailable"),
      getTurnCheckpoint: vi.fn(async () => undefined),
      restoreCheckpoint: vi.fn(async () => ({ sha: "b".repeat(40), parentSha: "a".repeat(40), paths: [] })),
    };
    app = Fastify();
    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    app.addHook("onRequest", async (request) => setCurrentUser(request, user));
    const ctx = {
      store,
      config: { storage: { root: "" }, gitlab: { baseUrl: "https://gitlab.example.com" } },
      conversations: runner,
    } as unknown as OpsContext;
    app.register(async (scope) => registerConversationRoutes(scope, ctx));
    await app.ready();
  }

  function createConversation(request: string) {
    return store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request, ownerUserId: "user-1",
    });
  }

  function post(url: string, payload?: unknown) {
    return app.inject({
      method: "POST",
      url,
      ...(payload === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, payload: JSON.stringify(payload) }),
    });
  }

  it("未知轮次一律 404，且不会触达运行器", async () => {
    await setup();
    const { conversationId } = createConversation("first");
    const responses = [
      await app.inject({ method: "GET", url: `/api/ops/conversations/${conversationId}/turns/missing/checkpoint` }),
      await post(`/api/ops/conversations/${conversationId}/turns/missing/restore`, { confirm: true }),
      await post(`/api/ops/conversations/${conversationId}/turns/missing/fork`, { message: "again" }),
      await post(`/api/ops/conversations/${conversationId}/turns/missing/cancel`),
      await post(`/api/ops/conversations/${conversationId}/turns/missing/executions/exec-1/cancel`),
      await post(`/api/ops/conversations/${conversationId}/turns/missing/subagents/run-1/steer`, { text: "focus" }),
      await post(`/api/ops/conversations/${conversationId}/turns/missing/subagents/run-1/cancel`),
    ];
    for (const response of responses) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "conversation turn not found" });
    }
    for (const stub of Object.values(runner)) expect(stub).not.toHaveBeenCalled();
    // 反馈要定位到轮次：未知轮次按参数非法处理，而不是写入一条指向空轮次的记录。
    const feedback = await post(`/api/ops/conversations/${conversationId}/feedback`, { turnId: "missing", content: "hi" });
    expect(feedback.statusCode).toBe(400);
    expect(feedback.json()).toEqual({ error: "invalid conversation turn ID" });
    expect(store.listConversationFeedback(10, 0).total).toBe(0);
  });

  it("别的会话的轮次不能借用本会话路径", async () => {
    await setup();
    const mine = createConversation("mine");
    const other = createConversation("other");
    const response = await post(`/api/ops/conversations/${mine.conversationId}/turns/${other.turnId}/cancel`);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "conversation turn not found" });
    expect(runner.cancelTurn).not.toHaveBeenCalled();
  });

  it("真实轮次通过存在性校验后继续处理", async () => {
    await setup();
    const { conversationId, turnId } = createConversation("first");
    // cancelTurn 返回 false 表示轮次不在运行：应回 409，而不是被守卫拦成 404。
    const response = await post(`/api/ops/conversations/${conversationId}/turns/${turnId}/cancel`);
    expect(response.statusCode).toBe(409);
    expect(runner.cancelTurn).toHaveBeenCalledWith(turnId);
  });
});
