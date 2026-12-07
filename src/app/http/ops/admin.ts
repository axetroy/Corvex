import type { FastifyInstance } from "fastify";
import { currentUser, requireAdmin } from "../../auth/context.js";
import type { ConversationFeedbackFilter, ConversationFeedbackStatus } from "../../../model.js";
import { buildFeedbackExport } from "../../feedback-export.js";
import type { OpsContext } from "../context.js";
import { idParam, optionalInteger, queryParam, readJsonObject, sendBinary, sendJson } from "../respond.js";
import { registerSkillManagementRoutes } from "./skill-management.js";
import { registerSubagentDefinitionRoutes } from "./subagents.js";

const feedbackFilters: readonly ConversationFeedbackFilter[] = ["unresolved", "pending", "in_progress", "resolved"];
const feedbackStatuses: readonly ConversationFeedbackStatus[] = ["pending", "in_progress", "resolved"];


/**
 * 管理员接口统一挂在 `/api/ops/admin` 命名空间下。
 * 插件内的 onRequest 钩子对整个命名空间校验管理员身份。
 */
export function registerAdminRoutes(app: FastifyInstance, ctx: OpsContext): void {
  app.register(
    async (admin) => {
      admin.addHook("onRequest", async (request, reply) => {
        if (!requireAdmin(request, reply)) return reply;
      });

      admin.get("/users", async (_request, reply) => {
        sendJson(reply, 200, { items: ctx.store.listUsers() });
      });

      admin.put("/users/:id", async (request, reply) => {
        const id = (request.params as { id: string }).id;
        const body = readJsonObject(request, reply);
        if (!body) return;
        const hasAdmin = body.admin !== undefined;
        const hasDisabled = body.disabled !== undefined;
        if (!hasAdmin && !hasDisabled) {
          sendJson(reply, 400, { error: "admin or disabled is required" });
          return;
        }
        if (hasAdmin && typeof body.admin !== "boolean") {
          sendJson(reply, 400, { error: "admin must be a boolean" });
          return;
        }
        if (hasDisabled && typeof body.disabled !== "boolean") {
          sendJson(reply, 400, { error: "disabled must be a boolean" });
          return;
        }
        const actor = currentUser(request);
        // 管理员不能取消自己的管理员身份，避免把自己锁在管理后台之外。
        if (hasAdmin && body.admin === false && actor?.id === id) {
          sendJson(reply, 403, { error: "you cannot revoke your own administrator access" });
          return;
        }
        // 管理员不能禁用自己；要禁用必须先由他人取消管理员身份。
        if (hasDisabled && body.disabled === true && actor?.id === id) {
          sendJson(reply, 403, { error: "an administrator cannot disable itself; revoke admin first" });
          return;
        }
        try {
          if (hasAdmin) {
            if (!ctx.store.setUserAdmin(id, body.admin as boolean, actor?.id)) {
              sendJson(reply, 404, { error: "user not found" });
              return;
            }
          }
          if (hasDisabled) {
            if (!ctx.store.setUserDisabled(id, body.disabled as boolean)) {
              sendJson(reply, 404, { error: "user not found" });
              return;
            }
          }
          sendJson(reply, 200, { userId: id, ...(hasAdmin ? { admin: body.admin } : {}), ...(hasDisabled ? { disabled: body.disabled } : {}) });
        } catch (error) {
          sendJson(reply, 409, { error: error instanceof Error ? error.message : "could not update user" });
        }
      });

      // 运行中会话：管理员用它判断是否可以安全重启 Server（重启会中断 queued/running 轮次）。
      admin.get("/active-conversations", async (_request, reply) => {
        sendJson(reply, 200, {
          generatedAt: new Date().toISOString(),
          items: ctx.store.listActiveConversations(),
        });
      });

      // 知识问答门禁：管理员设置 3 题；答案只存哈希，接口不回显。
      admin.get("/kba", async (_request, reply) => {
        sendJson(reply, 200, ctx.kba.read());
      });

      admin.put("/kba", async (request, reply) => {
        const body = readJsonObject(request, reply);
        if (!body) return;
        const actor = currentUser(request)?.username ?? "admin";
        const result = ctx.kba.save(body, actor);
        if (!result.ok) {
          sendJson(reply, 400, { error: result.error });
          return;
        }
        sendJson(reply, 200, result.config);
      });

      admin.delete("/kba", async (_request, reply) => {
        sendJson(reply, 200, ctx.kba.reset());
      });

      // Global skills are admin-only; disk storage and lock file come from the shared routes.
      registerSkillManagementRoutes(admin, {
        storeForRequest: () => ctx.skills,
        gitlabForRequest: (request) => ctx.gitlabForRequest(request),
        gitlabBaseUrl: ctx.config.gitlab.baseUrl,
      });

      registerSubagentDefinitionRoutes(admin, ctx);

      // 执行环境配置：管理员专属，保存前走完整 fail-closed 校验。
      admin.get("/execution", async (_request, reply) => {
        sendJson(reply, 200, ctx.executionConfig.read());
      });

      admin.put("/execution", async (request, reply) => {
        const body = readJsonObject(request, reply);
        if (!body) return;
        const actor = currentUser(request)?.username ?? "admin";
        const result = ctx.executionConfig.save(body, actor);
        if (!result.ok) {
          sendJson(reply, 400, { error: result.error });
          return;
        }
        sendJson(reply, 200, result.payload);
      });

      admin.delete("/execution", async (_request, reply) => {
        sendJson(reply, 200, ctx.executionConfig.reset());
      });

      // 会话反馈：管理员分页查看、更新处理状态，并把关联会话轨迹导出为 JSON。
      admin.get("/feedback", async (request, reply) => {
        const query = request.query as Record<string, unknown>;
        const rawStatus = queryParam(query, "status") ?? "";
        const status = feedbackFilters.find((item) => item === rawStatus);
        if (rawStatus && !status) {
          sendJson(reply, 400, { error: "invalid status" });
          return;
        }
        const rawLimit = optionalInteger(queryParam(query, "limit"), 1, 100);
        const rawOffset = optionalInteger(queryParam(query, "offset"), 0, 1_000_000);
        if (rawLimit === false || rawOffset === false) {
          sendJson(reply, 400, { error: "invalid pagination" });
          return;
        }
        sendJson(reply, 200, ctx.store.listConversationFeedback(rawLimit ?? 25, rawOffset ?? 0, status));
      });

      admin.patch("/feedback/:id", async (request, reply) => {
        const id = idParam((request.params as { id: string }).id);
        if (!id) {
          sendJson(reply, 400, { error: "invalid feedback ID" });
          return;
        }
        const body = readJsonObject(request, reply);
        if (!body) return;
        let status: ConversationFeedbackStatus | undefined;
        if (body.status !== undefined) {
          if (typeof body.status !== "string" || !feedbackStatuses.some((item) => item === body.status)) {
            sendJson(reply, 400, { error: "invalid status" });
            return;
          }
          status = body.status as ConversationFeedbackStatus;
        }
        let note: string | undefined;
        if (body.note !== undefined) {
          if (typeof body.note !== "string" || body.note.length > 2_000) {
            sendJson(reply, 400, { error: "note must be at most 2000 characters" });
            return;
          }
          note = body.note.trim();
        }
        if (status === undefined && note === undefined) {
          sendJson(reply, 400, { error: "status or note is required" });
          return;
        }
        const feedback = ctx.store.updateConversationFeedback(id, {
          ...(status ? { status } : {}),
          ...(note !== undefined ? { note } : {}),
        });
        if (!feedback) {
          sendJson(reply, 404, { error: "feedback not found" });
          return;
        }
        sendJson(reply, 200, { feedback });
      });

      admin.get("/feedback/:id/export", async (request, reply) => {
        const id = idParam((request.params as { id: string }).id);
        const feedback = id ? ctx.store.getConversationFeedback(id) : undefined;
        if (!feedback) {
          sendJson(reply, 404, { error: "feedback not found" });
          return;
        }
        const exported = buildFeedbackExport(ctx.store, feedback);
        if (!exported) {
          sendJson(reply, 404, { error: "conversation not found" });
          return;
        }
        sendBinary(reply, exported.body, "text/markdown; charset=utf-8", {
          "content-disposition": `attachment; filename="${exported.filename}"`,
          "x-corvex-export-truncated": String(exported.truncated),
          // 导出包含完整会话原文，禁止任何缓存，避免落盘到共享缓存。
          "cache-control": "no-store",
        });
      });

      // 存储管理：只读扫描镜像与工作树目录，大小/修改时间为扫描瞬间的近似值。
      admin.get("/storage", async (_request, reply) => {
        try {
          const storage = await ctx.conversations.describeStorage();
          sendJson(reply, 200, {
            ...storage,
            workspaceSizeLimitBytes: ctx.config.storage.conversationWorkspaceMaxMb * 1024 * 1024,
          });
        } catch (error) {
          sendJson(reply, 500, { error: error instanceof Error ? error.message.slice(0, 8000) : "storage scan failed" });
        }
      });
    },
    { prefix: "/api/ops/admin" },
  );
}
