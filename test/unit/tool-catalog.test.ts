import { describe, expect, it } from "vitest";
import { buildToolCatalogSection, diffToolNames, fingerprintToolNames } from "../../src/agent/tool-catalog.js";

describe("tool catalog", () => {
  it("fingerprints the actual active tool set independent of order", () => {
    const a = fingerprintToolNames(["git_push", "git_status", "read_file"]);
    expect(fingerprintToolNames(["read_file", "git_push", "git_status"])).toBe(a);
    expect(fingerprintToolNames(["git_push", "git_status"])).not.toBe(a);
  });

  it("diffs added and removed tools", () => {
    expect(diffToolNames(
      ["git_push_branch", "git_publish", "git_status"],
      ["git_push", "git_status"],
    )).toEqual({ added: ["git_push"], removed: ["git_publish", "git_push_branch"] });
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
