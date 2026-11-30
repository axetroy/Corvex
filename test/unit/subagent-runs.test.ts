import { afterEach, describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";

describe("subagent run records and trace isolation", () => {
  let store: AppStore | undefined;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  it("persists lifecycle snapshots and keeps subagent traces out of the parent trajectory", async () => {
    store = await AppStore.open(":memory:");
    const created = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    const runId = "11111111-1111-4111-8111-111111111111";
    store.startSubagentRun({
      id: runId,
      conversationId: created.conversationId,
      turnId: created.turnId,
      name: "explore",
      status: "running",
      task: "inspect the repo",
      steps: [{ id: "tool-1", kind: "tool", text: "read_file", status: "completed", at: 1 }],
      startedAt: "2026-11-30T00:00:00.000Z",
    });
    store.updateSubagentRun(runId, {
      status: "completed",
      result: "report",
      steps: [{ id: "tool-1", kind: "tool", text: "read_file ✓", status: "completed", at: 1 }],
      durationMs: 1_200,
      finishedAt: "2026-11-30T00:00:01.200Z",
    });

    const runs = store.listSubagentRuns(created.conversationId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: runId, status: "completed", result: "report", durationMs: 1_200,
      steps: [{ text: "read_file ✓" }],
    });

    const scope = { turnId: created.turnId };
    store.startTrace({ ...scope, subAgentRunId: runId }, 1, "tool", "read_file");
    store.startTrace(scope, 1, "llm", "model");
    const parent = store.getTraceEntries(scope, 1);
    expect(parent).toHaveLength(1);
    expect(parent[0]?.name).toBe("model");
    expect(parent[0]?.subAgentRunId).toBeUndefined();
    const child = store.getTraceEntries({ ...scope, subAgentRunId: runId }, 1);
    expect(child).toHaveLength(1);
    expect(child[0]?.name).toBe("subagent:read_file");
    expect(child[0]?.subAgentRunId).toBe(runId);
  });

  it("persists subagent session entries and delivers background results once", async () => {
    store = await AppStore.open(":memory:");
    const created = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0, request: "first",
    });
    const runId = "22222222-2222-4222-8222-222222222222";
    store.startSubagentRun({
      id: runId, conversationId: created.conversationId, turnId: created.turnId,
      name: "explore", status: "completed", task: "bg", result: "background report",
      steps: [], startedAt: "2026-11-30T00:00:00.000Z",
    });
    store.saveSubagentSessionEntries(runId, '[{"type":"message"}]');
    store.markSubagentNotified(runId);
    expect(store.getSubagentSessionEntries(runId)).toBe('[{"type":"message"}]');
    expect(store.getSubagentRun(runId)?.conversationId).toBe(created.conversationId);
    expect(store.listUnnotifiedSubagentResults()).toHaveLength(0);

    const second = "33333333-3333-4333-8333-333333333333";
    store.startSubagentRun({
      id: second, conversationId: created.conversationId, turnId: created.turnId,
      name: "oracle", status: "completed", task: "bg2", result: "second report",
      steps: [], startedAt: "2026-11-30T00:01:00.000Z",
    });
    expect(store.listUnnotifiedSubagentResults()).toContainEqual(
      expect.objectContaining({ runId: second, result: "second report" }),
    );
  });
});
