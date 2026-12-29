// @ts-nocheck
import { describe, expect, it } from "vitest";
import { fallbackTurnCheckpoint } from "../../src/app/conversation-checkpoint.js";

describe("legacy turn checkpoints", () => {
  it("falls back to the pinned branch snapshot with no unpublished changes", () => {
    expect(fallbackTurnCheckpoint({ baseSha: "b".repeat(40) }, { headSha: "a".repeat(40) })).toEqual({
      sha: "a".repeat(40),
      parentSha: "b".repeat(40),
      paths: [],
    });
  });

  it("uses the snapshot itself as parent when no baseline exists", () => {
    expect(fallbackTurnCheckpoint({ baseSha: "" }, { headSha: "a".repeat(40) })).toEqual({
      sha: "a".repeat(40),
      parentSha: "a".repeat(40),
      paths: [],
    });
  });

  it("returns undefined for turns without a pinned snapshot", () => {
    expect(fallbackTurnCheckpoint({ baseSha: "b".repeat(40) }, { headSha: "" })).toBeUndefined();
  });
});
