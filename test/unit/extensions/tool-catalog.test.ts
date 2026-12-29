// @ts-nocheck
import { describe, expect, it } from "vitest";
import {
  buildToolCatalogSection,
  collectToolCatalogEntries,
  diffToolCatalog,
  fingerprintToolCatalog,
} from "../../../src/agent/extensions/tool-catalog/index.js";

describe("tool catalog", () => {
  it("fingerprints both names and descriptions, independent of order", () => {
    const entries = collectToolCatalogEntries(
      ["git_push", "git_status"],
      [
        { name: "git_push", description: "Push commits" },
        { name: "git_status", description: "Show status" },
      ],
    );
    const fp = fingerprintToolCatalog(entries);
    expect(fingerprintToolCatalog([...entries].reverse())).toBe(fp);
    expect(fingerprintToolCatalog(entries.map((entry) => (
      entry.name === "git_push" ? { ...entry, description: "Push to a remote branch" } : entry
    )))).not.toBe(fp);
    expect(fingerprintToolCatalog(entries.slice(1))).not.toBe(fp);
  });

  it("diffs added, removed and description-only changes", () => {
    expect(diffToolCatalog(
      [
        { name: "git_push_branch", description: "Push" },
        { name: "git_publish", description: "Publish" },
        { name: "git_status", description: "Old status" },
      ],
      [
        { name: "git_push", description: "Push" },
        { name: "git_status", description: "New status" },
      ],
    )).toEqual({
      added: ["git_push"],
      removed: ["git_publish", "git_push_branch"],
      changed: ["git_status"],
    });
  });

  it("lists the tools actually passed in, not a hardcoded catalog", () => {
    const section = buildToolCatalogSection({
      activeNames: ["git_push", "git_status"],
      allTools: [
        { name: "git_push", description: "Push commits to a remote branch" },
        { name: "git_status", description: "Show worktree status" },
        { name: "git_publish", description: "Removed tool" },
      ],
      language: "en",
    });
    expect(section).toContain("- git_push: Push commits");
    expect(section).toContain("- git_status: Show worktree status");
    expect(section).not.toContain("git_publish");
  });
});
