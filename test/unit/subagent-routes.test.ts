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

describe("subagent HTTP routes", () => {
  let directory = "";
  let store: AppStore;
  let app: ReturnType<typeof Fastify>;
  let user: AuthUser;
  let steerResult: "steered" | "buffered" | "unavailable";

  afterEach(async () => {
    await app?.close();
    store?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function setup(isAdmin = true) {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-routes-"));
    store = await AppStore.open(":memory:");
    steerResult = "steered";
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
      config: { storage: { root: directory }, gitlab: { baseUrl: "https://gitlab.example.com" }, agent: {} },
      skills: {},
      conversations: {
        steerSubagent: async () => steerResult,
        cancelSubagent: () => true,
      },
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

  it("only lets admins manage definitions and rejects tools outside the builtin union", async () => {
    await setup(false);
    expect((await app.inject({ method: "GET", url: "/api/ops/admin/subagents" })).statusCode).toBe(403);

    await app.close();
    await setup(true);
    const invalid = await app.inject({
      method: "PUT",
      url: "/api/ops/admin/subagents/note-taker",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({
        description: "notes", systemPrompt: "take notes", allowedTools: ["read_file", "git_push"], writable: false,
      }),
    });
    expect(invalid.statusCode).toBe(400);

    const valid = await app.inject({
      method: "PUT",
      url: "/api/ops/admin/subagents/note-taker",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({
        description: "notes", systemPrompt: "take notes", allowedTools: ["read_file"], writable: false,
      }),
    });
    expect(valid.statusCode).toBe(200);
    const list = await app.inject({ method: "GET", url: "/api/ops/admin/subagents" });
    expect(list.json<{ items: Array<{ name: string; source: string }> }>().items)
      .toContainEqual(expect.objectContaining({ name: "note-taker", source: "custom" }));
  });

  it("steers only an active run and reports buffered delivery", async () => {
    await setup();
    const { conversationId, turnId } = createConversation();
    const runId = "11111111-1111-4111-8111-111111111111";
    const url = `/api/ops/conversations/${conversationId}/turns/${turnId}/subagents/${runId}/steer`;
    const payload = JSON.stringify({ text: "also check tests" });
    const headers = { "content-type": "application/json" };
    expect((await app.inject({ method: "POST", url, headers, payload })).statusCode).toBe(202);
    steerResult = "buffered";
    const buffered = await app.inject({ method: "POST", url, headers, payload });
    expect(buffered.json<{ delivery: string }>().delivery).toBe("buffered");
    steerResult = "unavailable";
    expect((await app.inject({ method: "POST", url, headers, payload })).statusCode).toBe(409);
  });
});
