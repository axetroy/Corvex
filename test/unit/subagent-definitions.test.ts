// @ts-nocheck
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";
import { allowedSubagentTools, loadRepositorySubagents } from "../../src/agent/extensions/subagent/definitions.js";

describe("subagent definitions", () => {
  let directory = "";

  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("reads repository definitions but drops tools outside the builtin union", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-defs-"));
    const agentsDir = join(directory, ".corvex", "agents");
    await mkdir(agentsDir, { recursive: true });
    await writeFile(join(agentsDir, "scout.md"), [
      "---",
      "description: Fast read-only scout",
      "allowed-tools:",
      "  - read_file",
      "  - git_push",
      "---",
      "Inspect the worktree and report findings.",
    ].join("\n"));
    const definitions = await loadRepositorySubagents(directory);
    expect(definitions).toHaveLength(1);
    expect(definitions[0]?.name).toBe("scout");
    expect(definitions[0]?.allowedTools).toEqual(["read_file"]);
    expect(definitions[0]?.allowedTools.every((tool) => allowedSubagentTools.has(tool))).toBe(true);
  });

  it("persists custom definitions without expanding the tool set", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-subagent-store-"));
    const store = await AppStore.open(":memory:");
    try {
      store.upsertSubagentDefinition({
        name: "note-taker",
        description: "Takes notes",
        systemPrompt: "Summarize findings",
        allowedTools: ["read_file", "git_push"],
        writable: true,
      });
      const items = store.listSubagentDefinitions();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ name: "note-taker", allowedTools: ["read_file", "git_push"], writable: true });
      expect(store.deleteSubagentDefinition("note-taker")).toBe(true);
      expect(store.listSubagentDefinitions()).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});
