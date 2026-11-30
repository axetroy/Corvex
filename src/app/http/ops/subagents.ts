import type { FastifyInstance } from "fastify";
import { builtinSubagents, type StoredSubagentDefinition } from "../../../agent/extensions/subagent/index.js";
import { allowedSubagentTools } from "../../../agent/extensions/subagent/definitions.js";
import type { OpsContext } from "../context.js";
import { readJsonObject, sendJson } from "../respond.js";

const namePattern = /^[a-z][a-z0-9-]{0,63}$/;
const writerTools = new Set(builtinSubagents.find((item) => item.name === "writer")?.allowedTools ?? []);

/** 管理员维护自定义子代理定义；工具白名单只能从内置并集里做减法。 */
export function registerSubagentDefinitionRoutes(app: FastifyInstance, ctx: OpsContext): void {
  app.get("/subagents", async (_request, reply) => {
    const items = [
      ...builtinSubagents.map((item) => ({
        ...item, allowedTools: [...item.allowedTools], source: "builtin" as const,
      })),
      ...ctx.store.listSubagentDefinitions().map((item) => ({
        name: item.name, description: item.description, systemPrompt: item.systemPrompt,
        allowedTools: item.allowedTools, writable: item.writable, source: "custom" as const,
        updatedAt: item.updatedAt,
      })),
    ];
    sendJson(reply, 200, { items });
  });

  app.put("/subagents/:name", async (request, reply) => {
    const name = (request.params as { name: string }).name;
    const body = readJsonObject(request, reply);
    if (!body) return;
    if (!namePattern.test(name) || builtinSubagents.some((item) => item.name === name)) {
      sendJson(reply, 400, { error: "invalid or reserved subagent name" });
      return;
    }
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const systemPrompt = typeof body.systemPrompt === "string" ? body.systemPrompt.trim() : "";
    const writable = body.writable === true;
    const allowedTools = Array.isArray(body.allowedTools)
      ? body.allowedTools.filter((item): item is string => typeof item === "string")
      : [];
    if (!description || description.length > 500 || !systemPrompt || systemPrompt.length > 12_000) {
      sendJson(reply, 400, { error: "description and systemPrompt must be 1-500 / 1-12000 characters" });
      return;
    }
    if (allowedTools.length === 0 || allowedTools.length > 50 ||
        allowedTools.some((tool) => !allowedSubagentTools.has(tool))) {
      sendJson(reply, 400, { error: "allowedTools must be a non-empty subset of builtin tools" });
      return;
    }
    if (writable && allowedTools.some((tool) => !writerTools.has(tool))) {
      sendJson(reply, 400, { error: "a writable subagent cannot use tools outside the writer set" });
      return;
    }
    const definition: StoredSubagentDefinition = {
      name, description, systemPrompt, allowedTools: [...new Set(allowedTools)], writable,
    };
    ctx.store.upsertSubagentDefinition(definition);
    sendJson(reply, 200, { item: { ...definition, source: "custom" } });
  });

  app.delete("/subagents/:name", async (request, reply) => {
    const name = (request.params as { name: string }).name;
    if (!ctx.store.deleteSubagentDefinition(name)) {
      sendJson(reply, 404, { error: "custom subagent not found" });
      return;
    }
    sendJson(reply, 200, { deleted: true });
  });
}
