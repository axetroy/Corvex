// @ts-nocheck
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createSkillInstallExtension } from "../../../src/agent/extensions/skill/install.js";
import type { InstallSkillResult } from "../../../src/agent/skill-install.js";

type ToolResult = {
  content: { text: string }[];
  details: unknown;
  isError?: boolean;
};

function makeResult(installed: string[], errors: string[]): InstallSkillResult {
  return { installed, errors, skipped: [], available: [] };
}

function register(install: (request: { source: string; skill?: string }) => Promise<InstallSkillResult>) {
  let tool: { execute: (id: string, params: Record<string, unknown>) => Promise<ToolResult> } | undefined;
  createSkillInstallExtension({ install })({
    registerTool: (registered) => { tool = registered; },
  } as unknown as ExtensionAPI);
  return tool!;
}

describe("install_skill tool result status", () => {
  it("marks install errors as isError so the trace shows failed", async () => {
    const tool = register(async () => makeResult([], ["The operation was aborted due to timeout"]));
    const result = await tool.execute("1", { source: "https://github.com/axetroy/nodapt" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("timeout");
  });

  it("marks thrown failures and empty sources as isError too", async () => {
    const thrown = register(async () => { throw new Error("network down"); });
    expect((await thrown.execute("1", { source: "x" })).isError).toBe(true);
    const empty = register(async () => makeResult([], []));
    expect((await empty.execute("1", { source: "  " })).isError).toBe(true);
  });

  it("leaves successful installs without isError", async () => {
    const tool = register(async () => makeResult(["nodapt"], []));
    const result = await tool.execute("1", { source: "axetroy/nodapt" });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual(makeResult(["nodapt"], []));
  });
});
