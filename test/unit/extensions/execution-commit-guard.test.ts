// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createExecutionExtension,
  type RunCommandToolOptions,
} from "../../../src/agent/extensions/execution/index.js";

type Tool = {
  name: string;
  execute: (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;
};

function collectTools(options: RunCommandToolOptions): Map<string, Tool> {
  const tools = new Map<string, Tool>();
  const pi = { registerTool: (tool: Tool) => { tools.set(tool.name, tool); } } as unknown as ExtensionAPI;
  createExecutionExtension(options)(pi);
  return tools;
}

function collectTool(options: RunCommandToolOptions): Tool {
  return collectTools(options).get("run_command")!;
}

function options(): { options: RunCommandToolOptions; run: ReturnType<typeof vi.fn> } {
  const run = vi.fn(async () => ({
    command: "", backend: "local" as const, exitCode: 0, stdout: "ok", stderr: "",
    truncated: false, durationMs: 1, aborted: false,
  }));
  return {
    run,
    options: {
      backend: { kind: "local", run },
      cwd: "/workspace",
      maxTimeoutMs: 10_000,
      maxOutputBytes: 1024,
    },
  };
}

describe("run_command commit guard", () => {
  it("marks non-zero exits and rejected commands as failed", async () => {
    const { options: opts, run } = options();
    run.mockResolvedValueOnce({
      command: "npm test", backend: "local", exitCode: 1, stdout: "FAIL", stderr: "",
      truncated: false, durationMs: 2, aborted: false,
    });
    const tool = collectTool(opts);
    expect((await tool.execute("c1", { command: "npm test" })).isError).toBe(true);
    expect((await tool.execute("c2", { command: "git commit -m x" })).isError).toBe(true);
    run.mockResolvedValueOnce({
      command: "echo ok", backend: "local", exitCode: 0, stdout: "ok", stderr: "",
      truncated: false, durationMs: 1, aborted: false,
    });
    expect((await tool.execute("c3", { command: "echo ok" })).isError).toBeUndefined();
  });

  it("rejects git commits without executing them", async () => {
    const { options: opts, run } = options();
    const tool = collectTool(opts);
    const result = await tool.execute("c1", { command: "git commit -m 'do it'" });
    expect(result.content[0]!.text).toContain("command: rejected");
    expect(result.content[0]!.text).toContain("git_commit");
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects author overrides and commit-tree, but allows ordinary git reads", async () => {
    const { options: opts, run } = options();
    const tool = collectTool(opts);
    await tool.execute("c2", { command: "git -c user.name=Someone commit-tree HEAD^{tree}" });
    expect(run).not.toHaveBeenCalled();
    await tool.execute("c3", { command: "git status --short" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("blocks commit and push through paths, extensions, variables and nested shells", async () => {
    const { options: opts, run } = options();
    const tool = collectTool(opts);
    const blocked = [
      "g=git; $g commit -m pwn",
      "/usr/bin/git commit -m pwn",
      "git.exe commit -m pwn",
      "git --git-dir=/tmp/e.git commit -m pwn",
      'sh -c "git commit -m pwn"',
      "git push origin HEAD:main",
      "git revert --no-edit HEAD",
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='!git commit -m pwn' git x",
      "git config core.hooksPath /tmp/hooks",
      "$(git commit -m pwn)",
      // shell obfuscation: quotes / backslashes must not break git detection
      "g'i't commit -m pwn",
      "g\\it commit -m pwn",
      "'git' commit -m pwn",
      '`git` commit -m pwn',
      // script interpreter indirection: script contents cannot be scanned for git writes
      "bash script.sh",
      "sh ./deploy.sh",
      "python3 commit_script.py",
      "node git-commit.js",
    ];
    for (const [index, command] of blocked.entries()) {
      const result = await tool.execute(`blocked-${index}`, { command });
      expect(result.content[0]!.text, command).toContain("command: rejected");
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("allows read-only git inspection commands", async () => {
    const { options: opts, run } = options();
    const tool = collectTool(opts);
    for (const [index, command] of [
      "git status --short",
      "git log --oneline -5",
      "git diff HEAD -- src",
      "git show --stat HEAD",
      "git branch --show-current",
      "git -C repo log --oneline",
    ].entries()) {
      const result = await tool.execute(`read-${index}`, { command });
      expect(result.content[0]!.text, command).not.toContain("command: rejected");
    }
    expect(run).toHaveBeenCalledTimes(6);
  });

  it("does not expose or mark background jobs from another conversation", async () => {
    const { options: opts } = options();
    const jobId = "99999999-9999-4999-8999-999999999999";
    const snapshot = {
      jobId, conversationId: "conversation-a", command: "node build.js", status: "completed",
      exitCode: 0, stdout: "secret build output", truncated: false, durationMs: 10,
    };
    const markNotified = vi.fn(async () => undefined);
    const poll = vi.fn(async () => snapshot);
    const detached = { poll, markNotified } as unknown as NonNullable<RunCommandToolOptions["detached"]>;

    const otherConversation = collectTools({ ...opts, conversationId: "conversation-b", detached }).get("wait_exec")!;
    const denied = await otherConversation.execute("w1", { jobId });
    expect(denied.content[0]!.text).toContain("unknown jobId");
    expect(denied.content[0]!.text).not.toContain("secret build output");
    expect(markNotified).not.toHaveBeenCalled();

    const sameConversation = collectTools({ ...opts, conversationId: "conversation-a", detached }).get("wait_exec")!;
    const allowed = await sameConversation.execute("w2", { jobId });
    expect(allowed.content[0]!.text).toContain("secret build output");
    expect(markNotified).toHaveBeenCalledWith(jobId);
  });
});
