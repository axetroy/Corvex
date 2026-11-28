import { afterEach, describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";
import { buildFeedbackExport } from "../../src/app/feedback-export.js";

describe("feedback export", () => {
  let store: AppStore | undefined;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  async function seeded() {
    store = await AppStore.open(":memory:");
    const created = store.createConversation({
      projectId: 7, projectName: "group/project", targetBranch: "main",
      headSha: "a".repeat(40), actorId: 0,
      request: "use glpat-abcdefghijklmnopqrstuvwxyz from /Users/alice/private",
    });
    const claimed = store.claimConversationTurn(created.turnId);
    if (!claimed) throw new Error("turn was not claimed");
    const traceId = store.startTrace(
      { kind: "conversation", turnId: claimed.turnId }, claimed.attempt,
      "tool", "web_fetch", "", null,
      { input: "Bearer abcdefghijklmnopqrstuvwxyz" },
    );
    store.finishTrace(traceId, "succeeded", 12, 1, 2, undefined, "host: /home/bob/.ssh/id_rsa");
    const feedback = store.createConversationFeedback({
      conversationId: created.conversationId, turnId: created.turnId,
      userId: "user-1", username: "alice", content: "token glpat-zzzzzzzzzzzzzzzzzz",
    });
    return { created, feedback };
  }

  it("exports conversation, turns and trajectory with redaction", async () => {
    const { created, feedback } = await seeded();
    const exported = buildFeedbackExport(store!, feedback);
    expect(exported).toBeDefined();
    expect(exported!.filename).toMatch(/^conversation-[a-f0-9]{8}-[a-f0-9]{8}\.json$/);
    expect(exported!.truncated).toBe(false);
    const text = exported!.body.toString("utf8");
    const data = JSON.parse(text) as Record<string, unknown>;
    expect(data.format).toBe("corvex-conversation-feedback/v1");
    expect((data.conversation as Record<string, unknown>).id).toBe(created.conversationId);
    expect((data.messages as unknown[]).length).toBeGreaterThan(0);
    expect((data.turns as unknown[]).length).toBeGreaterThan(0);
    expect((data.trajectory as unknown[]).length).toBeGreaterThan(0);
    expect(text).toContain("web_fetch");
    expect(text).not.toContain("glpat-abcdefghijklmnopqrstuvwxyz");
    expect(text).not.toContain("glpat-zzzzzzzzzzzzzzzzzz");
    expect(text).not.toContain("/Users/alice/private");
    expect(text).not.toContain("/home/bob/.ssh/id_rsa");
    expect(text).toContain("[REDACTED]");
  });

  it("returns undefined when the linked conversation is gone", async () => {
    const { created, feedback } = await seeded();
    store!.deleteConversation(created.conversationId);
    expect(buildFeedbackExport(store!, feedback)).toBeUndefined();
  });
});
