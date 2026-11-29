import { describe, expect, it } from "vitest";
import { contextNoticeText, microcompactNoticeText, projectGuidanceNoticeText, responseWaitNoticeText } from "../../src/agent/context-notice.js";
import { isTransientContextNotice } from "../../src/model.js";

describe("context change notices", () => {
  it("describes a finished compaction with token counts in both languages", () => {
    expect(contextNoticeText("zh-CN", "end", 42_000, 12_000)).toBe("上下文已压缩：42000 → 12000 token");
    expect(contextNoticeText("en", "end", 42_000, 12_000)).toBe("Context compacted: 42000 → 12000 tokens");
  });

  it("describes an in-progress compaction and a failure", () => {
    expect(contextNoticeText("zh-CN", "start")).toBe("正在压缩上下文…");
    expect(contextNoticeText("en", "failed")).toBe("Context compaction failed; continuing.");
  });

  it("describes the history-trimming retry", () => {
    expect(contextNoticeText("zh-CN", "trim")).toBe("历史上下文过长，已裁剪后重试。");
    expect(contextNoticeText("en", "trim")).toBe("History was too long; retried with trimmed context.");
  });
});

describe("context trigger notices", () => {
  const info = { reason: "threshold", tokens: 17_885, window: 32_768, threshold: 12_288 };

  it("explains a threshold-triggered compaction in Chinese", () => {
    expect(contextNoticeText("zh-CN", "start", 17_885, undefined, info))
      .toBe("上下文已达 17885/32768 token（55%），达到压缩阈值 12288，正在压缩…");
  });

  it("explains a threshold-triggered compaction in English", () => {
    expect(contextNoticeText("en", "start", 17_885, undefined, info))
      .toBe("Context is at 17885/32768 tokens (55%), reached the compaction threshold 12288; compacting...");
  });

  it("uses a shorter message when the trigger details are unknown", () => {
    expect(contextNoticeText("en", "start", 17_885)).toBe("Compacting context...");
  });
});

describe("project guidance notices", () => {
  it("reports the loaded AGENTS.md size and truncation in both languages", () => {
    expect(projectGuidanceNoticeText("zh-CN", 4096, true)).toContain("已按预算截断");
    expect(projectGuidanceNoticeText("en", 4096, false)).toContain("4096 bytes");
  });
});

describe("response wait notices", () => {
  it("shows elapsed time and the stall deadline in both languages", () => {
    expect(responseWaitNoticeText("zh-CN", 30, 180)).toContain("已等待 30 秒");
    expect(responseWaitNoticeText("en", 30, 180)).toContain("(30s)");
    expect(responseWaitNoticeText("en", 30, 180)).toContain("180s");
  });
});

describe("microcompact notices", () => {
  it("reports how many old tool results were pruned", () => {
    expect(microcompactNoticeText("zh-CN", 3, 4200)).toBe("已裁剪 3 条旧工具结果，节省约 4200 字符。");
    expect(microcompactNoticeText("en", 3, 4200)).toBe("Pruned 3 older tool results (~4200 chars).");
  });
});

describe("transient context notices", () => {
  it("treats waiting progress notices as transient", () => {
    expect(isTransientContextNotice("waiting-0ab10175-258d-48b7-a708-1510dc4cbcd0")).toBe(true);
  });

  it("keeps durable process notices in the timeline", () => {
    for (const id of [
      "project-guidance-0ab10175",
      "submodule-private-brand",
      "context-trim",
      "microcompact-3",
    ]) {
      expect(isTransientContextNotice(id), id).toBe(false);
    }
  });
});

