// @ts-nocheck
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

  it("轻量状态与整轮读取保持一致", async () => {
    const { local } = await openFile();
    const created = createTurn(local);
    expect(local.getConversationTurnState(created.conversationId, created.turnId))
      .toEqual({ status: "queued", lastError: "", headSha: "a".repeat(40) });
    expect(local.claimConversationTurn(created.turnId)).toBeDefined();
    expect(local.getConversationTurnState(created.conversationId, created.turnId))
      .toEqual({ status: "running", lastError: "", headSha: "a".repeat(40) });
    local.cancelConversationTurn(created.turnId, "user cancelled");

    const full = local.getConversationTurn(created.conversationId, created.turnId)!;
    const state = local.getConversationTurnState(created.conversationId, created.turnId)!;
    expect(state).toEqual({ status: full.status, lastError: full.lastError, headSha: full.headSha });
    expect(state.status).toBe("cancelled");
    expect(state.lastError).toBe("user cancelled");
  });

  it("轮次不存在或不属于该会话时状态为空、存在性为假", async () => {
    const { local } = await openFile();
    const created = createTurn(local);
    expect(local.getConversationTurnState(created.conversationId, "missing")).toBeUndefined();
    expect(local.getConversationTurnState("missing", created.turnId)).toBeUndefined();
    expect(local.hasConversationTurn(created.conversationId, created.turnId)).toBe(true);
    expect(local.hasConversationTurn(created.conversationId, "missing")).toBe(false);
    // 跨会话的 turnId 不能通过归属校验。
    expect(local.hasConversationTurn("missing", created.turnId)).toBe(false);
  });

  it("为审计读取建立 (action, resource, id) 索引", async () => {
    const { path, local } = await openFile();
    createTurn(local);
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      // 轮次时间线：两个条件都等值，且按 id 排序，索引可直接有序读出。
      const timeline = reader.prepare(
        "EXPLAIN QUERY PLAN SELECT result, created_at FROM audit_events WHERE resource=? AND action=? ORDER BY id",
      ).all("turn-1", "conversation_turn") as Array<{ detail: string }>;
      const timelineDetails = timeline.map((row) => row.detail).join("\n");
      expect(timelineDetails).toContain("audit_events_action_resource_idx");
      expect(timelineDetails).not.toContain("TEMP B-TREE");

      // 执行历史：按 action 过滤 + resource 前缀匹配，至少不再全表扫描。
      const executions = reader.prepare(
        "EXPLAIN QUERY PLAN SELECT resource, result, created_at FROM audit_events WHERE action=? AND resource LIKE ? ORDER BY id DESC LIMIT ?",
      ).all("command_execution", "conv-1:%", 100) as Array<{ detail: string }>;
      expect(executions.map((row) => row.detail).join("\n")).toContain("audit_events_action_resource_idx");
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
