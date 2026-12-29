// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createGitExtension } from "../../../src/agent/extensions/git/index.js";
import { text, type GitToolAdapter } from "../../../src/agent/git/common.js";

type RegisteredTool = {
  name: string;
  execute: (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
};

function fakeAdapter(): GitToolAdapter {
  return {
    status: vi.fn(async () => ({ clean: true, files: [] })),
    log: vi.fn(async () => ({ commits: [], truncated: false })),
    show: vi.fn(async () => ({ sha: "a".repeat(40), output: "", truncated: false })),
    diff: vi.fn(async () => ({ diff: "", truncated: false })),
    clone: vi.fn(async () => ({ path: "/workspace", headSha: "a".repeat(40) })),
    branches: vi.fn(async () => ({ branches: ["main"], head: "a".repeat(40) })),
    createBranch: vi.fn(async () => ({ name: "task", sha: "a".repeat(40) })),
    switchBranch: vi.fn(async () => ({ name: "task", sha: "a".repeat(40) })),
    checkout: vi.fn(async () => ({ name: "task", sha: "a".repeat(40), fromRemote: false })),
    pull: vi.fn(async () => ({ sha: "a".repeat(40), fetched: true })),
    sync: vi.fn(async () => ({ projectId: 7, branches: ["fix/security"] })),
    merge: vi.fn(async () => ({ sha: "b".repeat(40), ref: "main" })),
    commit: vi.fn(async () => ({ sha: "b".repeat(40), paths: ["a.ts"] })),
    push: vi.fn(async () => ({ branch: "fix/security", sha: "b".repeat(40) })),
    revert: vi.fn(async () => ({ sha: "c".repeat(40), revertedSha: "b".repeat(40) })),
    rebase: vi.fn(async () => ({ sha: "d".repeat(40), onto: "main" })),
    cherryPick: vi.fn(async () => ({ sha: "e".repeat(40), pickedSha: "a".repeat(40) })),
  };
}

function collect(adapter: GitToolAdapter): RegisteredTool[] {
  const registered: RegisteredTool[] = [];
  const pi = { registerTool: (tool: RegisteredTool) => registered.push(tool) } as unknown as ExtensionAPI;
  createGitExtension(adapter, { allowGitWrites: true })(pi);
  return registered;
}

describe("git write consent gate", () => {
  async function toolWithConsent(allow: boolean) {
    const adapter = fakeAdapter();
    const registered: RegisteredTool[] = [];
    const pi = { registerTool: (tool: RegisteredTool) => registered.push(tool) } as unknown as ExtensionAPI;
    createGitExtension(adapter, { allowGitWrites: allow })(pi);
    return { adapter, tool: (name: string) => registered.find((item) => item.name === name)! };
  }

  it("refuses commit and push without explicit user consent", async () => {
    const { adapter, tool } = await toolWithConsent(false);
    const commit = await tool("git_commit").execute("1", { message: "auto" });
    expect(commit.content[0]!.text).toContain("did not explicitly ask");
    expect(adapter.commit).not.toHaveBeenCalled();
    const push = await tool("git_push").execute("2", { branch: "feature/test" });
    expect(push.content[0]!.text).toContain("did not explicitly ask");
    expect(adapter.push).not.toHaveBeenCalled();
  });

  it("allows the same tools when consent is granted", async () => {
    const { adapter, tool } = await toolWithConsent(true);
    await tool("git_commit").execute("1", { message: "explicit" });
    expect(adapter.commit).toHaveBeenCalledWith("explicit");
    // 省略信息时由服务端根据 diff 生成，不把占位信息交给适配器。
    await tool("git_commit").execute("1b", {});
    expect(adapter.commit).toHaveBeenCalledWith(undefined);
  });
});

describe("consolidated Git tools", () => {
  it("registers inspect, workspace and change tools", () => {
    const names = collect(fakeAdapter()).map((tool) => tool.name);
    expect(names.sort()).toEqual([
      "git_branches", "git_checkout", "git_clone", "git_commit", "git_diff", "git_log",
      "git_merge", "git_pull", "git_sync", "git_push", "git_rebase", "git_cherry_pick", "git_revert", "git_show", "git_status", "git_branch",
    ].sort());
  });

  it("forwards bounded arguments without exposing URLs or flags", async () => {
    const adapter = fakeAdapter();
    const registered = collect(adapter);
    const find = (name: string) => registered.find((tool) => tool.name === name)!;
    await find("git_log").execute("1", { limit: 5, path: "src/a.ts" });
    expect(adapter.log).toHaveBeenCalledWith(5, "src/a.ts", undefined);
    await find("git_log").execute("1b", { limit: 5, path: "worktree://src/a.ts" });
    expect(adapter.log).toHaveBeenCalledWith(5, "src/a.ts", undefined);
    await find("git_log").execute("1c", { limit: 5, ref: "origin/main" });
    expect(adapter.log).toHaveBeenCalledWith(5, undefined, "origin/main");
    await find("git_branch").execute("2", { action: "create", name: "corvex/task" });
    expect(adapter.createBranch).toHaveBeenCalledWith("corvex/task", undefined);
    await find("git_checkout").execute("2b", { name: "feature/mr" });
    expect(adapter.checkout).toHaveBeenCalledWith("feature/mr");
    await find("git_merge").execute("3", { ref: "main" });
    expect(adapter.merge).toHaveBeenCalledWith("main", undefined);
    await find("git_commit").execute("4", { message: "fix" });
    expect(adapter.commit).toHaveBeenCalledWith("fix");
    await find("git_push").execute("4b", { branch: "fix/security" });
    expect(adapter.push).toHaveBeenCalledWith("fix/security", undefined, undefined);
    await find("git_push").execute("4c", { branch: "fix/security", sha: "b".repeat(40) });
    expect(adapter.push).toHaveBeenCalledWith("fix/security", "b".repeat(40), undefined);
    await find("git_push").execute("4d", { branch: "fix/security", newBranch: "fix/security-v2" });
    expect(adapter.push).toHaveBeenCalledWith("fix/security", undefined, "fix/security-v2");
    await find("git_rebase").execute("5a", { onto: "main" });
    expect(adapter.rebase).toHaveBeenCalledWith("main");
    await find("git_cherry_pick").execute("5b", { sha: "a".repeat(40) });
    expect(adapter.cherryPick).toHaveBeenCalledWith("a".repeat(40), undefined);
    await find("git_revert").execute("5", { sha: "a".repeat(40) });
    expect(adapter.revert).toHaveBeenCalledWith("a".repeat(40));
  });

  it("sanitizes host paths from git errors before they reach the model", async () => {
    const adapter = fakeAdapter();
    adapter.status = vi.fn(async () => {
      throw new Error("fatal: /Users/me/project: permission denied");
    });
    const statusTool = collect(adapter).find((tool) => tool.name === "git_status")!;
    await expect(statusTool.execute("1", {})).rejects.toThrow("fatal: <path>: permission denied");
  });

  it("serializes an empty result as a text string instead of undefined", () => {
    const result = text(undefined);
    expect(result.content).toEqual([{ type: "text", text: "null" }]);
  });

  it("returns an explicit result when there is nothing to commit or save", async () => {
    const adapter = fakeAdapter();
    adapter.commit = vi.fn(async () => undefined);
    const registered = collect(adapter);
    const find = (name: string) => registered.find((tool) => tool.name === name)!;

    const commit = await find("git_commit").execute("1", { message: "noop" });
    expect(commit.content[0]?.text).toContain('"committed":false');
    expect(commit.content[0]?.text).toContain('Do not call git_commit again');
    const push = await find("git_push").execute("2", { branch: "feature/test" });
    expect(push.content[0]?.text).toContain('"branch":"fix/security"');
    expect(commit.content[0]?.text).toBeTypeOf("string");
    expect(push.content[0]?.text).toBeTypeOf("string");
  });
});
