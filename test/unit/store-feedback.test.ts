import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";

describe("conversation feedback store", () => {
  let store: AppStore | undefined;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function seeded() {
    store = undefined;
    return AppStore.open(":memory:").then((opened) => {
      store = opened;
      const created = opened.createConversation({
        projectId: 7, projectName: "group/project", targetBranch: "main",
        headSha: "a".repeat(40), actorId: 0, request: "first",
      });
      return created;
    });
  }

  it("creates, lists and updates feedback", async () => {
    const { conversationId } = await seeded();
    const feedback = store!.createConversationFeedback({
      conversationId, turnId: "turn-1", userId: "user-1", username: "alice", content: "按钮点不动",
    });
    expect(feedback).toMatchObject({
      conversationId, turnId: "turn-1", userId: "user-1", username: "alice",
      content: "按钮点不动", status: "pending", note: "",
    });
    expect(store!.listConversationFeedback(10, 0)).toEqual({ items: [feedback], total: 1 });

    const handled = store!.updateConversationFeedback(feedback.id, { status: "in_progress", note: "已复现" });
    expect(handled).toMatchObject({ status: "in_progress", note: "已复现" });
    expect(store!.listConversationFeedback(10, 0, "resolved").total).toBe(0);
    expect(store!.listConversationFeedback(10, 0, "in_progress").items[0]?.id).toBe(feedback.id);
    expect(store!.updateConversationFeedback("missing", { status: "resolved" })).toBeUndefined();
  });

  it("filters unresolved feedback by default semantics", async () => {
    const { conversationId } = await seeded();
    for (const [content, status] of [["a", "pending"], ["b", "in_progress"], ["c", "resolved"]] as const) {
      const item = store!.createConversationFeedback({
        conversationId, turnId: "turn-1", userId: "user-1", username: "alice", content,
      });
      store!.updateConversationFeedback(item.id, { status });
    }
    expect(store!.listConversationFeedback(10, 0, "unresolved").items.map((item) => item.content).sort())
      .toEqual(["a", "b"]);
    expect(store!.listConversationFeedback(10, 0, "resolved").total).toBe(1);
  });

  it("migrates a legacy feedback table so unbound reports can be stored", async () => {
    const directory = await mkdtemp(join(tmpdir(), "corvex-feedback-migration-"));
    const path = join(directory, "state.db");
    const initial = await AppStore.open(path);
    initial.close();
    const raw = new DatabaseSync(path);
    raw.exec(`
      DROP INDEX IF EXISTS conversation_feedback_order_idx;
      DROP INDEX IF EXISTS conversation_feedback_status_idx;
      CREATE TABLE conversation_feedback_old (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL DEFAULT '', user_id TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO conversation_feedback_old SELECT * FROM conversation_feedback;
      DROP TABLE conversation_feedback;
      ALTER TABLE conversation_feedback_old RENAME TO conversation_feedback;
      CREATE INDEX conversation_feedback_order_idx ON conversation_feedback(created_at DESC,id DESC);
      CREATE INDEX conversation_feedback_status_idx ON conversation_feedback(status,created_at DESC,id DESC);
      DELETE FROM runtime_settings WHERE key='schema:unbound-feedback';
    `);
    raw.close();
    const migrated = await AppStore.open(path);
    const feedback = migrated.createConversationFeedback({
      conversationId: "", turnId: "", userId: "user-1", username: "alice", content: "unbound",
    });
    expect(feedback.conversationId).toBe("");
    expect(migrated.listConversationFeedback(10, 0).total).toBe(1);
    migrated.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("removes feedback together with the conversation", async () => {
    const { conversationId } = await seeded();
    store!.createConversationFeedback({
      conversationId, turnId: "turn-1", userId: "user-1", username: "alice", content: "bug",
    });
    expect(store!.deleteConversation(conversationId)).toBe(true);
    expect(store!.listConversationFeedback(10, 0)).toEqual({ items: [], total: 0 });
  });
});
