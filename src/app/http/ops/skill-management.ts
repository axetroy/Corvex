import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { errorMessage } from "../../../errors.js";
import { readJsonObject, sendJson } from "../respond.js";
import { parseSkillDocument, validateSkillDocument } from "../../../agent/skills.js";
import { readSkillFilesFromArchive, skillImportLimits } from "../../../agent/skill-import.js";
import { fetchSourceArchive, type SkillSourceChannel, type SkillSourceInput } from "../../../agent/skill-sources.js";
import { computeSkillHash, type SkillImportPreviewInput, type SkillLockEntry, type SkillStore } from "../../../agent/skill-store.js";
import type { GitLabClient } from "../../../gitlab/client.js";

/** 管理员维护全局技能；登录用户维护自己的技能。两者共用同一套路由实现。 */
export interface SkillManagementOptions {
  storeForRequest(request: FastifyRequest): SkillStore;
  gitlabForRequest(request: FastifyRequest): GitLabClient;
  gitlabBaseUrl: string;
}

/** 管理员提交的是完整 SKILL.md；解析与校验失败时返回错误文本。 */
function parseSkillDocumentBody(body: Record<string, unknown>): { document: string; name: string } | { error: string } {
  if (typeof body.document !== "string" || !body.document.trim()) {
    return { error: "document (SKILL.md) is required" };
  }
  try {
    const parsed = parseSkillDocument(body.document);
    const problems = validateSkillDocument(parsed);
    if (problems.length > 0) return { error: problems.join("; ") };
    return { document: body.document.trim(), name: parsed.name };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "invalid SKILL.md" };
  }
}

/** 只有记录了远程来源的技能可以回源更新；system/manual/upload 一律跳过。 */
export function updatableSkillSource(entry: SkillLockEntry): SkillSourceInput | undefined {
  const value = entry.sourceValue || entry.sourceUrl || "";
  if (!value) return undefined;
  const ref = entry.ref ?? entry.commit;
  if (entry.source === "github") return { channel: "github", value, ...(ref ? { ref } : {}) };
  if (entry.source === "gitlab") return { channel: "gitlab", value, ...(ref ? { ref } : {}) };
  if (entry.source === "url") return { channel: "url", value };
  return undefined;
}

export function skillFolderFromPath(skillPath?: string): string {
  const slash = skillPath?.lastIndexOf("/") ?? -1;
  return slash > 0 ? skillPath!.slice(0, slash) : ".";
}

/** 有界并发：检查更新时避免几十个技能同时打远程下载。 */
async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await run(items[index]!);
    }
  }));
  return results;
}

/** 注册在某个带前缀的 Fastify 实例上；路由均为 /skills、/skills/import/preview、/skills/import、/skills/verify。 */
export function registerSkillManagementRoutes(app: FastifyInstance, options: SkillManagementOptions): void {
  app.get("/skills", async (request, reply) => {
    sendJson(reply, 200, { items: await options.storeForRequest(request).list() });
  });

  // 磁盘被直接编辑时先按指纹刷新，再返回解析/发现诊断。
  app.get("/skills/diagnostics", async (request, reply) => {
    const store = options.storeForRequest(request);
    await store.refreshIfStale();
    sendJson(reply, 200, { items: await store.diagnostics() });
  });

  app.post("/skills", async (request, reply) => {
    const body = readJsonObject(request, reply);
    if (!body) return;
    const parsed = parseSkillDocumentBody(body);
    if ("error" in parsed) {
      sendJson(reply, 400, { error: parsed.error });
      return;
    }
    const store = options.storeForRequest(request);
    if (await store.get(parsed.name)) {
      sendJson(reply, 409, { error: "skill name already exists" });
      return;
    }
    sendJson(reply, 201, await store.create(parsed.document));
  });

  app.put("/skills/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const body = readJsonObject(request, reply);
    if (!body) return;
    const parsed = parseSkillDocumentBody(body);
    if ("error" in parsed) {
      sendJson(reply, 400, { error: parsed.error });
      return;
    }
    const store = options.storeForRequest(request);
    const existing = await store.get(id);
    if (!existing) {
      sendJson(reply, 404, { error: "skill not found" });
      return;
    }
    // 磁盘目录名就是技能名；改名等于新建，走删除 + 新建避免目录与文档不一致。
    if (parsed.name !== id) {
      sendJson(reply, 400, { error: "renaming a skill is not supported; delete and create it again" });
      return;
    }
    sendJson(reply, 200, await store.update(id, parsed.document));
  });

  app.delete("/skills/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!await options.storeForRequest(request).remove(id)) {
      sendJson(reply, 404, { error: "skill not found or protected" });
      return;
    }
    sendJson(reply, 200, { deleted: true });
  });

  /** 把上传的 ZIP 或远程来源归一成同一份预览输入。 */
  const resolveImportSource = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<SkillImportPreviewInput | undefined> => {
    const contentType = String(request.headers["content-type"] ?? "").toLowerCase();
    if (contentType.startsWith("application/zip") || contentType.startsWith("application/octet-stream")) {
      if (!Buffer.isBuffer(request.body)) throw new Error("ZIP archive body is required");
      const query = request.query as { filename?: string };
      const filename = String(query.filename ?? "skills.zip");
      return { archive: request.body, source: "upload", sourceValue: filename };
    }
    // Fastify 的 JSON parser 被全局移除，request.body 是原始 Buffer，必须走统一解析。
    const body = readJsonObject(request, reply);
    if (!body) return undefined;
    const channel = String(body.channel ?? "") as SkillSourceChannel;
    const value = String(body.value ?? "").trim();
    if (!["url", "github", "gitlab"].includes(channel) || !value) {
      throw new Error("channel and value are required");
    }
    const fetched = await fetchSourceArchive(
      {
        channel,
        value,
        ...(typeof body.ref === "string" && body.ref.trim() ? { ref: body.ref.trim() } : {}),
        ...(typeof body.path === "string" && body.path.trim() ? { path: body.path.trim() } : {}),
      },
      { gitlab: options.gitlabForRequest(request), gitlabBaseUrl: options.gitlabBaseUrl },
    );
    // archive 只在这里短暂存在，store 会立刻写盘，不在缓存中保留。
    return {
      archive: fetched.archive,
      source: channel,
      sourceValue: value,
      sourceUrl: fetched.sourceUrl,
      commit: fetched.commit,
      ref: typeof body.ref === "string" && body.ref.trim() ? body.ref.trim() : undefined,
      path: fetched.path ?? (typeof body.path === "string" && body.path.trim() ? body.path.trim() : undefined),
    };
  };

  // 导入预览：列出来源里的全部技能，默认全选，由用户勾选后再确认导入。
  app.post("/skills/import/preview", async (request, reply) => {
    try {
      const resolved = await resolveImportSource(request, reply);
      if (!resolved) return;
      if (resolved.archive.byteLength > skillImportLimits.maxArchiveBytes) {
        sendJson(reply, 413, { error: `ZIP exceeds the ${skillImportLimits.maxArchiveBytes} byte limit` });
        return;
      }
      sendJson(reply, 200, await options.storeForRequest(request).createImportPreview(resolved));
    } catch (cause) {
      sendJson(reply, 400, { error: cause instanceof Error ? cause.message : "skill import preview failed" });
    }
  });

  app.post("/skills/import", async (request, reply) => {
    const body = readJsonObject(request, reply);
    if (!body) return;
    const token = String(body.token ?? "");
    const selected = Array.isArray(body.selected)
      ? body.selected.filter((item): item is string => typeof item === "string")
      : [];
    try {
      const result = await options.storeForRequest(request).importSkills({
        token, selected, overwrite: body.overwrite === true,
      });
      sendJson(reply, 201, result);
    } catch (cause) {
      sendJson(reply, 400, { error: cause instanceof Error ? cause.message : "skill import failed" });
    }
  });

  // 只读检查：按锁里的来源重新下载并比对目录哈希，不写盘、不加文件锁。
  app.post("/skills/update/check", async (request, reply) => {
    const body = readJsonObject(request, reply);
    if (!body) return;
    const ids = Array.isArray(body.ids)
      ? new Set(body.ids.filter((id): id is string => typeof id === "string"))
      : undefined;
    const store = options.storeForRequest(request);
    const entries = (await store.listLockEntries()).filter(({ name }) => !ids || ids.has(name));
    const items = await mapLimited(entries, 4, async ({ name, entry }) => {
      const source = updatableSkillSource(entry);
      const base = {
        id: name,
        name,
        skillPath: entry.skillPath ?? "",
        localStatus: (await store.get(name))?.status ?? "missing",
      };
      if (!source) {
        return {
          ...base, updatable: false, reason: entry.source, remoteChanged: false,
        };
      }
      try {
        const fetched = await fetchSourceArchive(source, {
          gitlab: options.gitlabForRequest(request),
          gitlabBaseUrl: options.gitlabBaseUrl,
        });
        const files = await readSkillFilesFromArchive(fetched.archive, skillFolderFromPath(entry.skillPath));
        const remoteHash = computeSkillHash(files);
        return {
          ...base, updatable: true, remoteChanged: remoteHash !== entry.computedHash, remoteHash,
        };
      } catch (cause) {
        return {
          ...base, updatable: true, remoteChanged: false, error: errorMessage(cause),
        };
      }
    });
    sendJson(reply, 200, { items });
  });

  // 准备更新：来源只能由服务端从锁文件派生，返回现有预览 token 走既有导入确认流程。
  app.post("/skills/update/prepare", async (request, reply) => {
    const body = readJsonObject(request, reply);
    if (!body) return;
    const id = String(body.id ?? "");
    const store = options.storeForRequest(request);
    const entry = await store.getLockEntry(id);
    const source = entry && updatableSkillSource(entry);
    if (!entry || !source) {
      sendJson(reply, 400, { error: "skill has no reproducible remote source" });
      return;
    }
    try {
      const fetched = await fetchSourceArchive(source, {
        gitlab: options.gitlabForRequest(request),
        gitlabBaseUrl: options.gitlabBaseUrl,
      });
      const preview = await store.createImportPreview({
        archive: fetched.archive,
        source: entry.source as "url" | "github" | "gitlab",
        sourceValue: entry.sourceValue || entry.sourceUrl,
        ...(fetched.sourceUrl ? { sourceUrl: fetched.sourceUrl } : {}),
        ...(fetched.commit ? { commit: fetched.commit } : {}),
        ...(source.ref ? { ref: source.ref } : {}),
      });
      sendJson(reply, 200, preview);
    } catch (cause) {
      sendJson(reply, 400, { error: errorMessage(cause) });
    }
  });

  // 按锁文件校验磁盘状态；frozen 模式拒绝任何无法恢复的差异。
  app.post("/skills/verify", async (request, reply) => {
    const body = readJsonObject(request, reply);
    if (!body) return;
    const checkOnly = body.checkOnly === true;
    const frozen = !checkOnly && body.frozen === true;
    try {
      const items = await options.storeForRequest(request).verifyAndRestore(frozen, checkOnly);
      sendJson(reply, 200, { items });
    } catch (cause) {
      sendJson(reply, 409, { error: cause instanceof Error ? cause.message : "skill verification failed" });
    }
  });
}
