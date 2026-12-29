// @ts-nocheck
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildTaskStateMarkdown,
  createTaskStateExtension,
  maxTaskStateBytes,
  readTaskStateFile,
  writeTaskStateFile,
  type TaskStateSnapshot,
} from "../../../src/agent/extensions/task-state/index.js";

const snapshot = (): TaskStateSnapshot => ({
  conversationId: "conv-1",
  goal: ["tests pass"],
  plan: [{ text: "fix parser", status: "completed" }],
  progress: "last answer",
  evidence: "git_diff: succeeded",
  turns: 3,
  status: "active",
});

describe("task state handoff", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  it("builds a bounded, redacted markdown projection", () => {
    const markdown = buildTaskStateMarkdown(snapshot(), "en");
    expect(markdown).toContain("# Task handoff state");
    expect(markdown).toContain("tests pass");
    expect(markdown).toContain("[completed] fix parser");
    expect(markdown).toContain("last answer");
    expect(Buffer.byteLength(markdown, "utf8")).toBeLessThanOrEqual(maxTaskStateBytes);
  });

  it("writes and reads the handoff file atomically", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-task-state-"));
    await writeTaskStateFile(root, "conv-1", "# handoff\n");
    expect(await readTaskStateFile(root, "conv-1")).toBe("# handoff\n");
    expect(await readTaskStateFile(root, "bad/id")).toBeUndefined();
  });

  it("refreshes the handoff file at agent_end", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-task-state-"));
    let handler: (() => Promise<void>) | undefined;
    const pi = {
      on: (name: string, fn: () => Promise<void>) => {
        if (name === "agent_end") handler = fn;
        return () => { handler = undefined; };
      },
    } as unknown as ExtensionAPI;
    createTaskStateExtension({
      language: "en",
      snapshot,
      write: (markdown) => writeTaskStateFile(root, "conv-1", markdown),
    })(pi);
    await handler?.();
    const saved = await readFile(join(root, "task-state", "conv-1.md"), "utf8");
    expect(saved).toContain("tests pass");
  });
});
