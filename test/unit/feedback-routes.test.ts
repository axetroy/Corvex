// @ts-nocheck
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthUser } from "../../src/app/auth/model.js";
import { setCurrentUser } from "../../src/app/auth/context.js";
import type { OpsContext } from "../../src/app/http/context.js";
import { registerAdminRoutes } from "../../src/app/http/ops/admin.js";
import { registerConversationRoutes } from "../../src/app/http/ops/conversations.js";
import { AppStore } from "../../src/store.js";

describe("feedback HTTP routes", () => {
  let directory = "";
  let store: AppStore;
  let app: ReturnType<typeof Fastify>;
  let user: AuthUser;

  afterEach(async () => {
    await app?.close();
    store?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function setup(isAdmin = true) {
    directory = await mkdtemp(join(tmpdir(), "corvex-feedback-routes-"));
    store = await AppStore.open(":memory:");
    user = {
      id: "user-1", gitlabUserId: 1, username: "alice", name: "Alice", avatarUrl: "",
      accessToken: "", refreshToken: "", tokenExpiresAt: 0, isAdmin, disabled: false, lastLoginAt: "",
    };
    app = Fastify();
    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    app.addHook("onRequest", async (request) => setCurrentUser(request, user));
    const ctx = {
      store,
      config: { storage: { root: directory }, gitlab: { baseUrl: "https://gitlab.example.com" } },
      skills: {},
    } as unknown as OpsContext;
    app.register(async (scope) => registerConversationRoutes(scope, ctx));
    app.register(async (scope) => registerAdminRoutes(scope, ctx));
    await app.ready();
  }

  function createConversation() {
    return store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first", ownerUserId: "user-1",
    });
  }

  it("records the conversation and current turn from a user report", async () => {
    await setup();
    const { conversationId, turnId } = createConversation();
    const response = await app.inject({
      method: "POST",
      url: `/api/ops/conversations/${conversationId}/feedback`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ turnId, content: "按钮点不动" }),
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().feedback).toMatchObject({
      conversationId, turnId, userId: "user-1", username: "alice", status: "pending",
    });
    expect(store.listConversationFeedback(10, 0).total).toBe(1);
  });

  it("accepts unbound feedback from pages without a conversation", async () => {
    await setup();
    const response = await app.inject({
      method: "POST",
      url: "/api/ops/feedback",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ content: "设置页报错" }),
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().feedback).toMatchObject({ conversationId: "", turnId: "", userId: "user-1" });
  });

  it("rejects invalid content and a turn from another conversation", async () => {
    await setup();
    const { conversationId } = createConversation();
    const blank = await app.inject({
      method: "POST",
      url: `/api/ops/conversations/${conversationId}/feedback`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ content: "   " }),
    });
    expect(blank.statusCode).toBe(400);
    const foreign = await app.inject({
      method: "POST",
      url: `/api/ops/conversations/${conversationId}/feedback`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ turnId: "not-in-this-conversation", content: "bug" }),
    });
    expect(foreign.statusCode).toBe(400);
  });

  it("does not let non-owners report someone else's conversation", async () => {
    await setup();
    const { conversationId } = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first", ownerUserId: "other-user",
    });
    const response = await app.inject({
      method: "POST",
      url: `/api/ops/conversations/${conversationId}/feedback`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ content: "bug" }),
    });
    expect(response.statusCode).toBe(404);
  });

  it("lets admins list, handle and export feedback", async () => {
    await setup();
    const { conversationId, turnId } = createConversation();
    const feedback = store.createConversationFeedback({
      conversationId, turnId, userId: "user-1", username: "alice", content: "bug",
    });
    const listed = await app.inject({ method: "GET", url: "/api/ops/admin/feedback?status=unresolved" });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().total).toBe(1);
    const resolved = await app.inject({
      method: "PATCH", url: `/api/ops/admin/feedback/${feedback.id}`,
      headers: { "content-type": "application/json" }, payload: JSON.stringify({ status: "resolved" }),
    });
    expect(resolved.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/ops/admin/feedback?status=unresolved" })).json().total).toBe(0);
    expect((await app.inject({ method: "GET", url: "/api/ops/admin/feedback?status=resolved" })).json().total).toBe(1);

    const invalid = await app.inject({
      method: "PATCH", url: `/api/ops/admin/feedback/${feedback.id}`,
      headers: { "content-type": "application/json" }, payload: JSON.stringify({ status: "nope" }),
    });
    expect(invalid.statusCode).toBe(400);
    const patched = await app.inject({
      method: "PATCH", url: `/api/ops/admin/feedback/${feedback.id}`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ status: "resolved", note: "已修复" }),
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().feedback).toMatchObject({ status: "resolved", note: "已修复" });

    const exported = await app.inject({ method: "GET", url: `/api/ops/admin/feedback/${feedback.id}/export` });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["content-type"]).toContain("text/markdown");
    expect(exported.headers["content-disposition"]).toContain(".md");
    expect(exported.body).toContain("# BUG 反馈");
    expect(exported.body).toContain("## 会话记录");
  });

  it("denies non-admins and reports missing feedback", async () => {
    await setup(false);
    const denied = await app.inject({ method: "GET", url: "/api/ops/admin/feedback" });
    expect(denied.statusCode).toBe(403);
    const missing = await app.inject({ method: "GET", url: "/api/ops/admin/feedback/missing/export" });
    expect(missing.statusCode).toBe(403);
  });
});
