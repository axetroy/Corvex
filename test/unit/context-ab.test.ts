import { describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";
import type { CorvexConfig } from "../../src/config/config.js";
import { analyzeConversation, renderContextAbReport } from "../../src/app/context-ab.js";

const config = {
  agent: {
    contextWindow: 131_072,
    maxOutputTokens: 4_096,
    compactionReserveTokens: 0,
    compactionKeepRecentTokens: 20_000,
    compactionTriggerPercent: 85,
    model: "test-model",
  },
} as unknown as CorvexConfig;

describe("context engine A/B analysis", () => {
  it("compares both engines on stored history without writing state", async () => {
    const store = await AppStore.open(":memory:");
    try {
      const created = store.createConversation({
        projectId: 7, projectName: "g/p", targetBranch: "main",
        headSha: "a".repeat(40), actorId: 0, request: "investigate the issue",
      });
      store.claimConversationTurn(created.turnId);
      store.finishConversationTurn(created.turnId, "the issue was caused by a race condition");
      const conversation = store.getConversation(created.conversationId)!;

      const row = await analyzeConversation(store, config, conversation);
      expect(row.turns).toBe(1);
      expect(row.tokens).toBeGreaterThan(0);
      expect(row.corvex.threshold).toBeGreaterThan(0);
      expect(typeof row.corvex.wouldCompact).toBe("boolean");
      expect(row.acp.contextUsage).toBeGreaterThanOrEqual(0);
      expect(typeof row.acp.shouldInject).toBe("boolean");
      expect(store.getAcpState(created.conversationId)).toBeUndefined();

      const report = renderContextAbReport([row]);
      expect(report).toContain("# Context engine A/B");
      expect(report).toContain("| 1 |");
    } finally {
      store.close();
    }
  });

  it("lists long conversations for analysis", async () => {
    const store = await AppStore.open(":memory:");
    try {
      const first = store.createConversation({
        projectId: 7, projectName: "g/p", targetBranch: "main",
        headSha: "a".repeat(40), actorId: 0, request: "short",
      });
      store.claimConversationTurn(first.turnId);
      store.finishConversationTurn(first.turnId, "done");
      expect(store.listConversationsForAnalysis(10, 1)).toHaveLength(1);
      expect(store.listConversationsForAnalysis(10, 2)).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});
