import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";

describe("AppStore 轮次读取", () => {
  let directory = "";
  let store: AppStore | undefined;

  afterEach(async () => {
    store?.close();
    store = undefined;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  /** 状态查询要与整轮读取对照，索引与聚合测试也需要第二个连接，故统一用文件库。 */
  async function openFile(): Promise<{ path: string; local: AppStore }> {
    directory = await mkdtemp(join(tmpdir(), "corvex-turn-status-"));
    const path = join(directory, "corvex.db");
    const local = await AppStore.open(path);
    store = local;
    return { path, local };
  }

  function createTurn(local: AppStore) {
    return local.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
  }

  it("只读状态与整轮读取保持一致", async () => {
    const { local } = await openFile();
    const created = createTurn(local);
    expect(local.getConversationTurnStatus(created.conversationId, created.turnId))
      .toEqual({ status: "queued", lastError: "" });
    expect(local.claimConversationTurn(created.turnId)).toBeDefined();
    expect(local.getConversationTurnStatus(created.conversationId, created.turnId))
      .toEqual({ status: "running", lastError: "" });
    local.cancelConversationTurn(created.turnId, "user cancelled");

    const full = local.getConversationTurn(created.conversationId, created.turnId)!;
    const status = local.getConversationTurnStatus(created.conversationId, created.turnId)!;
    expect(status).toEqual({ status: full.status, lastError: full.lastError });
    expect(status.status).toBe("cancelled");
    expect(status.lastError).toBe("user cancelled");
  });

  it("轮次不存在或不属于该会话时返回 undefined", async () => {
    const { local } = await openFile();
    const created = createTurn(local);
    expect(local.getConversationTurnStatus(created.conversationId, "missing")).toBeUndefined();
    expect(local.getConversationTurnStatus("missing", created.turnId)).toBeUndefined();
  });

  it("为轮次时间线的审计查询建立索引，且无需临时排序", async () => {
    const { path, local } = await openFile();
    createTurn(local);
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      const plan = reader.prepare(
        "EXPLAIN QUERY PLAN SELECT result, created_at FROM audit_events WHERE resource=? AND action=? ORDER BY id",
      ).all("turn-1", "conversation_turn") as Array<{ detail: string }>;
      const details = plan.map((row) => row.detail).join("\n");
      expect(details).toContain("audit_events_resource_action_idx");
      expect(details).not.toContain("TEMP B-TREE");
    } finally {
      reader.close();
    }
  });

  it("按轮次一次汇总轨迹统计", async () => {
    const { path, local } = await openFile();
    const created = createTurn(local);
    const claimed = local.claimConversationTurn(created.turnId)!;
    const raw = new DatabaseSync(path);
    try {
      const insert = raw.prepare(
        `INSERT INTO conversation_trace
         (turn_id,attempt,kind,name,status,started_at,input_tokens,output_tokens)
         VALUES(?,?,?,?,?,?,?,?)`,
      );
      insert.run(claimed.turnId, 1, "llm", "model", "succeeded", "2026-01-01T00:00:00.000Z", 10, 5);
      insert.run(claimed.turnId, 1, "llm", "model", "succeeded", "2026-01-01T00:00:01.000Z", 7, 3);
      insert.run(claimed.turnId, 1, "tool", "read_file", "succeeded", "2026-01-01T00:00:02.000Z", null, null);
    } finally {
      raw.close();
    }

    const stats = local.getConversationStats(created.conversationId)!;
    expect(stats.turns).toHaveLength(1);
    expect(stats.turns[0]).toMatchObject({ modelCalls: 2, toolCalls: 1, inputTokens: 17, outputTokens: 8 });
    // 汇总与逐轮相加必须一致：聚合只换实现，不换语义。
    expect(stats).toMatchObject({ modelCalls: 2, toolCalls: 1, inputTokens: 17, outputTokens: 8 });
  });
});
