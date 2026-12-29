// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  builtinSubagents, createSubagentExtension, filterSubagentTools, SubagentStoppedError,
} from "../../../src/agent/extensions/subagent/index.js";

describe("read-only subagents", () => {
  it("builtin read-only definitions contain no write, command or delegation tools", () => {
    expect(builtinSubagents.map((item) => item.name)).toEqual([
      "explore", "reviewer", "writer", "researcher", "oracle", "evidence-auditor",
    ]);
    for (const definition of builtinSubagents.filter((item) => !item.writable)) {
      expect(definition.allowedTools).toContain("read_file");
      for (const denied of ["spawn_subagent", "run_command", "git_commit", "git_push", "write_file", "edit_file"]) {
        expect(definition.allowedTools).not.toContain(denied);
      }
    }
  });

  it("defines a write-capable subagent without Git or GitLab write tools", () => {
    const writer = builtinSubagents.find((item) => item.name === "writer");
    expect(writer?.writable).toBe(true);
    expect(writer?.allowedTools).toContain("write_file");
    expect(writer?.allowedTools).toContain("edit_file");
    expect(writer?.allowedTools).toContain("delete_file");
    for (const denied of ["git_commit", "git_push", "git_rebase", "create_merge_request", "post_mr_note"]) {
      expect(writer?.allowedTools).not.toContain(denied);
    }
  });

  it("keeps research and advisory roles read-only", () => {
    for (const name of ["researcher", "oracle", "evidence-auditor"]) {
      const definition = builtinSubagents.find((item) => item.name === name);
      expect(definition?.writable).toBeFalsy();
      for (const denied of ["write_file", "edit_file", "delete_file", "git_commit", "git_push"]) {
        expect(definition?.allowedTools).not.toContain(denied);
      }
    }
    expect(builtinSubagents.find((item) => item.name === "researcher")?.allowedTools)
      .toContain("web_search");
    expect(builtinSubagents.find((item) => item.name === "oracle")?.allowedTools)
      .not.toContain("web_fetch");
  });

  it("filters extension tool registration to the allow-list", () => {
    const registered: string[] = [];
    const pi = {
      registerTool: (tool: { name: string }) => { registered.push(tool.name); },
    } as unknown as ExtensionAPI;
    const factory = filterSubagentTools((api) => {
      for (const name of ["read_file", "git_push", "write_file"]) api.registerTool({ name } as never);
    }, new Set(["read_file"]));
    factory(pi);
    expect(registered).toEqual(["read_file"]);
  });

  it("leaves the parent tool set untouched when no subagent filter is present", () => {
    const registered: string[] = [];
    const pi = {
      registerTool: (tool: { name: string }) => { registered.push(tool.name); },
    } as unknown as ExtensionAPI;
    filterSubagentTools((api) => {
      for (const name of ["read_file", "git_push"]) api.registerTool({ name } as never);
    })(pi);
    expect(registered).toEqual(["read_file", "git_push"]);
  });

  it("forwards model, resume and background options to the spawn hook", async () => {
    let execute: ((id: string, params: Record<string, unknown>) => Promise<unknown>) | undefined;
    let received: Record<string, unknown> | undefined;
    const pi = {
      registerTool: (tool: { name: string; execute: typeof execute }) => {
        if (tool.name === "spawn_subagent") execute = tool.execute;
      },
    } as unknown as ExtensionAPI;
    createSubagentExtension({
      depth: 0, maxDepth: 2, outputChars: 8_000,
      hooks: {
        definitions: () => builtinSubagents,
        resolve: async (name: string) => builtinSubagents.find((item) => item.name === name),
        spawn: async (input) => { received = input as unknown as Record<string, unknown>; return "ok"; },
      },
    })(pi);
    await execute!("call-2", {
      agent: "explore", task: "inspect", model: "fast-model",
      resume: "11111111-1111-4111-8111-111111111111", run_in_background: true,
    });
    expect(received).toMatchObject({
      model: "fast-model", resume: "11111111-1111-4111-8111-111111111111", background: true, depth: 1,
    });
  });

  it("reports a user stop as a neutral result instead of a failure the model may retry", async () => {
    let execute: ((id: string, params: { agent: string; task: string }) => Promise<{ content: Array<{ text?: string }> }>) | undefined;
    const pi = {
      registerTool: (tool: { name: string; execute: typeof execute }) => {
        if (tool.name === "spawn_subagent") execute = tool.execute;
      },
    } as unknown as ExtensionAPI;
    createSubagentExtension({
      depth: 0,
      maxDepth: 1,
      outputChars: 8_000,
      hooks: {
        definitions: () => builtinSubagents,
        resolve: async (name: string) => builtinSubagents.find((item) => item.name === name),
        spawn: async () => { throw new SubagentStoppedError(); },
      },
    })(pi);
    const result = await execute!("call-1", { agent: "explore", task: "inspect" });
    const text = result.content.map((item) => item.text ?? "").join("");
    expect(text).not.toContain("failed");
    expect(text).toContain("stopped by user");
    expect(text).toContain("do not retry");
  });
});
