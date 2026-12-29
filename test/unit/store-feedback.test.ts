// @ts-nocheck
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

  it("removes feedback together with the conversation", async () => {
    const { conversationId } = await seeded();
    store!.createConversationFeedback({
      conversationId, turnId: "turn-1", userId: "user-1", username: "alice", content: "bug",
    });
    expect(store!.deleteConversation(conversationId)).toBe(true);
    expect(store!.listConversationFeedback(10, 0)).toEqual({ items: [], total: 0 });
  });
});
