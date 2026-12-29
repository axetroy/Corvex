// @ts-nocheck
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthUser } from "../../src/app/auth/model.js";
import { setCurrentUser } from "../../src/app/auth/context.js";
import { attachOperationsAuth } from "../../src/app/http/auth.js";
import { createKbaChallenge, createKbaToken, verifyKbaToken } from "../../src/app/http/kba.js";
import { registerAuthRoutes } from "../../src/app/http/auth-routes.js";
import { registerAdminRoutes } from "../../src/app/http/ops/admin.js";
import type { OpsContext } from "../../src/app/http/context.js";
import { createCorvexHooks } from "../../src/app/hooks.js";
import { KbaService } from "../../src/app/kba-service.js";
import { KbaAttemptGuard } from "../../src/app/kba-attempt-guard.js";
import { AppStore } from "../../src/store.js";

describe("knowledge authentication HTTP routes", () => {
  let directory = "";
  let store: AppStore;
  let kba: KbaService;
  let app: ReturnType<typeof Fastify>;
  let attempts: KbaAttemptGuard;
  let user: AuthUser;
  const secret = () => "route-test-secret";
  const questions = [
    { question: "城市？", hint: "沿海", answer: "Shanghai" },
    { question: "口号？", hint: "四字", answer: "Move Fast" },
    { question: "宠物？", hint: "猫", answer: "Mimi" },
  ];

  afterEach(async () => {
    await app?.close();
    try { store?.close(); } catch { /* 已关闭 */ }
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  async function setup(enabled: boolean, admin = true) {
    directory = await mkdtemp(join(tmpdir(), "corvex-kba-routes-"));
    store = await AppStore.open(":memory:");
    user = {
      id: "user-1", gitlabUserId: 1, username: "alice", name: "Alice", avatarUrl: "",
      accessToken: "", refreshToken: "", tokenExpiresAt: 0, isAdmin: admin, disabled: false, lastLoginAt: "",
    };
    kba = new KbaService(store, secret);
    attempts = new KbaAttemptGuard();
    if (enabled) kba.save({ enabled: true, questions }, "admin");
    app = Fastify();
    app.addHook("onRequest", async (request) => setCurrentUser(request, user));
    app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => done(null, body));
    const ctx = {
      store, kba,
      config: { gitlab: { baseUrl: "https://gitlab.example.com" } },
      skills: {},
    } as unknown as OpsContext;
    const isVerified = (request: import("fastify").FastifyRequest): boolean => {
      const cookie = String(request.headers.cookie ?? "");
      const match = /(?:^|;\s*)corvex_kba=([^;]+)/.exec(cookie);
      return match ? verifyKbaToken(decodeURIComponent(match[1]!), secret(), kba.version()) : false;
    };
    attachOperationsAuth(app, {
      hooks: createCorvexHooks(),
      oauthConfigured: () => true,
      kbaRequired: (request) => kba.required() && !isVerified(request),
      kbaVerifyPath: "/api/auth/kba/verify",
    });
    app.register(async (scope) => registerAuthRoutes(scope, {
      oauth: { configured: true } as never,
      store,
      kba,
      secureCookie: () => false,
      secret,
      attempts,
    }));
    app.register(async (scope) => registerAdminRoutes(scope, ctx));
    app.get("/api/ops/ping", async (_request, reply) => reply.send({ ok: true }));
    await app.ready();
  }

  async function getChallenge() {
    const response = await app.inject({ method: "GET", url: "/api/auth/kba/questions" });
    const body = response.json() as { challenge: string; questions: Array<{ question: string; id: string }> };
    const answersByQuestion = new Map(questions.map((item) => [item.question, item.answer]));
    return {
      challenge: body.challenge,
      questions: body.questions,
      answers: body.questions.map((item) => answersByQuestion.get(item.question) ?? ""),
    };
  }

  it("gates ops APIs and reports kbaRequired in auth status", async () => {
    await setup(true);
    const blocked = await app.inject({ method: "GET", url: "/api/ops/ping" });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().kbaRequired).toBe(true);

    const status = await app.inject({ method: "GET", url: "/api/auth/status" });
    expect(status.statusCode).toBe(200);
    expect(status.json().kbaRequired).toBe(true);
    const q = await app.inject({ method: "GET", url: "/api/auth/kba/questions" });
    expect(q.statusCode).toBe(200);
    const drawn = q.json() as { challenge: string; questions: Array<{ id: string; question: string; hint: string }> };
    expect(drawn.questions).toHaveLength(3);
    expect(drawn.questions[0]).toEqual(expect.objectContaining({ question: expect.any(String), hint: expect.any(String), id: expect.any(String) }));
    expect(drawn.challenge).toEqual(expect.any(String));
    expect(JSON.stringify(q.json())).not.toContain("Shanghai");
  });

  it("sets a signed cookie on correct answers and opens the ops APIs", async () => {
    await setup(true);
    // 用真实签名 Cookie 模拟已通过（verify 接口本身在下方单独断言）。
    const { createKbaToken: makeToken } = await import("../../src/app/http/kba.js");
    const cookie = `corvex_kba=${encodeURIComponent(makeToken(secret(), kba.version()))}`;
    const ok = await app.inject({ method: "GET", url: "/api/ops/ping", headers: { cookie } });
    expect(ok.statusCode).toBe(200);
    const status = await app.inject({ method: "GET", url: "/api/auth/status", headers: { cookie } });
    expect(status.json().kbaRequired).toBe(false);
  });

  it("rejects wrong answers with 403 and keeps the gate closed", async () => {
    await setup(true);
    const { challenge } = await getChallenge();
    const wrong = await app.inject({
      method: "POST", url: "/api/auth/kba/verify",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ answers: ["beijing", "move fast", "mimi"], challenge }),
    });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects a forged or expired question challenge", async () => {
    await setup(true);
    const response = await app.inject({
      method: "POST", url: "/api/auth/kba/verify",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ answers: ["a", "b", "c"], challenge: "forged.token" }),
    });
    expect(response.statusCode).toBe(400);
  });

  it("rejects an expired question challenge", async () => {
    await setup(true);
    const expired = createKbaChallenge(secret(), kba.version(), ["a", "b", "c"], Date.now() - 10 * 60 * 1000);
    const response = await app.inject({
      method: "POST", url: "/api/auth/kba/verify",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ answers: ["a", "b", "c"], challenge: expired }),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid or expired question challenge" });
  });

  it("accepts normalized answers and writes the verification cookie", async () => {
    await setup(true);
    const { challenge, answers } = await getChallenge();
    const ok = await app.inject({
      method: "POST", url: "/api/auth/kba/verify",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ answers: answers.map((answer) => `  ${answer.toUpperCase()} `), challenge }),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ verified: true });
    const cookie = String(ok.headers["set-cookie"] ?? "");
    expect(cookie).toContain("corvex_kba=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Max-Age=2592000");
  });

  it("locks repeated wrong answers with 429 and a retry-after header", async () => {
    await setup(true);
    const { challenge } = await getChallenge();
    const wrong = {
      method: "POST" as const,
      url: "/api/auth/kba/verify",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ answers: ["x", "y", "z"], challenge }),
    };
    for (let i = 0; i < 5; i += 1) {
      const response = await app.inject(wrong);
      expect(response.statusCode).toBe(403);
    }
    const locked = await app.inject(wrong);
    expect(locked.statusCode).toBe(429);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
    expect(locked.json().retryAfterSeconds).toBeGreaterThan(0);
    const correct = await app.inject({
      ...wrong,
      payload: JSON.stringify({ answers: ["shanghai", "move fast", "mimi"], challenge }),
    });
    expect(correct.statusCode).toBe(429);
  });

  it("does not gate anything when knowledge authentication is off", async () => {
    await setup(false);
    expect((await app.inject({ method: "GET", url: "/api/ops/ping" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/auth/status" })).json().kbaRequired).toBe(false);
    expect((await app.inject({ method: "GET", url: "/api/auth/kba/questions" })).statusCode).toBe(404);
  });

  it("lets admins save and reset config, hiding answers", async () => {
    await setup(false);
    const saved = await app.inject({
      method: "PUT", url: "/api/ops/admin/kba",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ enabled: true, questions }),
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().enabled).toBe(true);
    expect(JSON.stringify(saved.json())).not.toContain("Shanghai");
    expect((await app.inject({ method: "GET", url: "/api/ops/ping" })).statusCode).toBe(403);

    const resetCookie = `corvex_kba=${encodeURIComponent(createKbaToken(secret(), kba.version()))}`;
    const reset = await app.inject({
      method: "DELETE", url: "/api/ops/admin/kba",
      headers: { cookie: resetCookie },
    });
    expect(reset.json().enabled).toBe(false);
    expect((await app.inject({ method: "GET", url: "/api/ops/ping" })).statusCode).toBe(200);
  });
});
