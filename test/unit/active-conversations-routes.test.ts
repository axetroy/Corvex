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
import { createTokenCipher } from "../../src/tokens.js";
import { AppStore } from "../../src/store.js";

describe("active conversations HTTP routes", () => {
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
    directory = await mkdtemp(join(tmpdir(), "corvex-active-routes-"));
    store = await AppStore.open(":memory:");
    user = {
      id: "user-1", gitlabUserId: 1, username: "alice", name: "Alice", avatarUrl: "",
      accessToken: "", refreshToken: "", tokenExpiresAt: 0, isAdmin, disabled: false, lastLoginAt: "",
    };
    const saved = store.upsertUser({
      gitlabUserId: 1, username: "alice", name: "Alice", avatarUrl: "",
      accessToken: "", refreshToken: "", expiresAt: 0,
    }, createTokenCipher("test"));
    user.id = saved.id;
    app = Fastify();
    app.addHook("onRequest", async (request) => setCurrentUser(request, user));
    const ctx = {
      store,
      config: { storage: { root: directory }, gitlab: { baseUrl: "https://gitlab.example.com" } },
    } as unknown as OpsContext;
    app.register(async (scope) => registerAdminRoutes(scope, ctx));
    await app.ready();
  }

  function createConversation(request = "请修复登录问题") {
    return store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "dev",
      headSha: "a".repeat(40), actorId: 1, request, ownerUserId: user.id,
    });
  }

  it("lists queued and running turns with owner, status and redacted request", async () => {
    await setup();
    const first = createConversation("token=supersecretvalue 请修复登录问题");
    const second = createConversation("第二个请求");
    store.claimConversationTurn(first.turnId);

    const response = await app.inject({ method: "GET", url: "/api/ops/admin/active-conversations" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.generatedAt).toEqual(expect.any(String));
    expect(body.items).toHaveLength(2);
    // 两条轮次可能同一毫秒创建，顺序由 id 决定，按 turnId 定位而不是按下标。
    const firstItem = body.items.find((item: { turnId: string }) => item.turnId === first.turnId);
    const secondItem = body.items.find((item: { turnId: string }) => item.turnId === second.turnId);
    expect(firstItem).toMatchObject({
      conversationId: first.conversationId,
      status: "running",
      ownerUsername: "alice",
      projectName: "group/project",
      targetBranch: "dev",
      attemptCount: 1,
    });
    expect(firstItem.request).not.toContain("supersecretvalue");
    expect(firstItem.request).toContain("[REDACTED]");
    expect(secondItem).toMatchObject({ status: "queued", attemptCount: 0 });
  });

  it("reports an empty list once every turn has finished", async () => {
    await setup();
    const { turnId } = createConversation();
    store.claimConversationTurn(turnId);
    store.finishConversationTurn(turnId, "已修复");
    const response = await app.inject({ method: "GET", url: "/api/ops/admin/active-conversations" });
    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([]);
  });

  it("denies non-admins", async () => {
    await setup(false);
    const response = await app.inject({ method: "GET", url: "/api/ops/admin/active-conversations" });
    expect(response.statusCode).toBe(403);
  });
});
