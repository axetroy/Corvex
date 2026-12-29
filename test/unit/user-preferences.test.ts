// @ts-nocheck
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthUser } from "../../src/app/auth/model.js";
import { setCurrentUser } from "../../src/app/auth/context.js";
import type { OpsContext } from "../../src/app/http/context.js";
import { registerUserPreferencesRoutes } from "../../src/app/http/ops/user-preferences.js";
import { AppStore } from "../../src/store.js";
import { createTokenCipher } from "../../src/tokens.js";

describe("server-side user preferences", () => {
  let store: AppStore | undefined;
  let app: ReturnType<typeof Fastify> | undefined;
  let user: AuthUser | undefined;

  afterEach(async () => {
    await app?.close();
    store?.close();
    store = undefined;
    app = undefined;
  });

  async function setup() {
    store = await AppStore.open(":memory:");
    user = store.upsertUser({
      gitlabUserId: 42, username: "developer", name: "Developer", avatarUrl: "",
      accessToken: "access", refreshToken: "refresh", expiresAt: 123_456,
    }, createTokenCipher("test-secret"));
    app = Fastify();
    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    app.addHook("onRequest", async (request) => {
      if (user) setCurrentUser(request, user);
    });
    app.register((scope) => registerUserPreferencesRoutes(scope, { store } as unknown as OpsContext));
    await app.ready();
  }

  it("stores preferences per user and returns safe defaults", async () => {
    await setup();
    expect(store!.getUserPreferences(user!.id)).toEqual({ localeMode: "system", themeMode: "system", stickyQuestion: true });
    expect(store!.setUserPreferences(user!.id, { localeMode: "zh-CN", themeMode: "dark", stickyQuestion: false })).toBe(true);
    expect(store!.getUserPreferences(user!.id)).toEqual({ localeMode: "zh-CN", themeMode: "dark", stickyQuestion: false });
    expect(store!.setUserPreferences("missing", { localeMode: "en", themeMode: "light", stickyQuestion: true })).toBe(false);
  });

  it("reads and updates preferences through the personal API", async () => {
    await setup();
    const initial = await app!.inject({ method: "GET", url: "/api/ops/me/preferences" });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toEqual({ localeMode: "system", themeMode: "system", stickyQuestion: true });

    const updated = await app!.inject({
      method: "PUT",
      url: "/api/ops/me/preferences",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ localeMode: "en", themeMode: "light", stickyQuestion: false }),
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({ localeMode: "en", themeMode: "light", stickyQuestion: false });

    const invalid = await app!.inject({
      method: "PUT",
      url: "/api/ops/me/preferences",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ localeMode: "fr", themeMode: "light" }),
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("requires a signed-in user", async () => {
    await setup();
    user = undefined;
    const response = await app!.inject({ method: "GET", url: "/api/ops/me/preferences" });
    expect(response.statusCode).toBe(401);
  });
});
