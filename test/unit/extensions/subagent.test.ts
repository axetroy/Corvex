import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { builtinSubagents, filterSubagentTools } from "../../../src/agent/extensions/subagent/index.js";

describe("read-only subagents", () => {
  it("builtin read-only definitions contain no write, command or delegation tools", () => {
    expect(builtinSubagents.map((item) => item.name)).toEqual(["explore", "reviewer", "writer"]);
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
});
