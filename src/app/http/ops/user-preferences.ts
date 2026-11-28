import type { FastifyInstance } from "fastify";
import type { UserLocaleMode, UserThemeMode } from "../../../model.js";
import { requireUser } from "../../auth/context.js";
import type { OpsContext } from "../context.js";
import { readJsonObject, sendJson } from "../respond.js";

const localeModes: readonly UserLocaleMode[] = ["system", "en", "zh-CN"];
const themeModes: readonly UserThemeMode[] = ["system", "light", "dark"];

/** 用户个人偏好：按登录用户保存在 SQLite，跨设备登录后仍生效。 */
export function registerUserPreferencesRoutes(app: FastifyInstance, ctx: OpsContext): void {
  app.get("/api/ops/me/preferences", async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    sendJson(reply, 200, ctx.store.getUserPreferences(user.id));
  });

  app.put("/api/ops/me/preferences", async (request, reply) => {
    const user = requireUser(request, reply);
    if (!user) return;
    const body = readJsonObject(request, reply);
    if (!body) return;
    const { localeMode, themeMode } = body;
    if (
      typeof localeMode !== "string" || !localeModes.includes(localeMode as UserLocaleMode) ||
      typeof themeMode !== "string" || !themeModes.includes(themeMode as UserThemeMode)
    ) {
      sendJson(reply, 400, { error: "invalid preferences" });
      return;
    }
    const current = ctx.store.getUserPreferences(user.id);
    const stickyQuestion = typeof body.stickyQuestion === "boolean" ? body.stickyQuestion : current.stickyQuestion;
    ctx.store.setUserPreferences(user.id, {
      localeMode: localeMode as UserLocaleMode,
      themeMode: themeMode as UserThemeMode,
      stickyQuestion,
    });
    sendJson(reply, 200, ctx.store.getUserPreferences(user.id));
  });
}
