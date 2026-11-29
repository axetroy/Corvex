import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { gitResult, iidSha, limitParam, optionalWorktreePath, pathParam, rebaseTargetParam, type GitToolAdapter } from "../../git/common.js";

/** 只读的 Git 检查工具：状态、历史、提交详情与工作区差异。 */
export function createGitInspectExtension(git: GitToolAdapter): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.registerTool({
      name: "git_status",
      label: "Git status",
      executionMode: "parallel",
      description: "Show the status of the worktree bound to this conversation. The repository and pinned revision are fixed; no arguments.",
      promptSnippet: "git_status: Inspect the current bound worktree before or after local edits.",
      parameters: Type.Object({}),
      execute: async () => gitResult(git.status()),
    });
    pi.registerTool({
      name: "git_log",
      label: "Git log",
      executionMode: "parallel",
      description: "Read recent commits reachable from the bound worktree HEAD. Limit is 1-50 (default 10); optional path is a worktree:// URI or worktree-relative path. Optional ref is a full SHA, local branch or origin/<branch> — use it to inspect an updated remote branch after git_sync without switching branches; only refs visible to this conversation are accepted.",
      promptSnippet: "git_log: Inspect recent commits; pass ref=origin/<branch> to see remote history after git_sync.",
      parameters: Type.Object({
        limit: limitParam,
        path: pathParam,
        // 可选起点：完整 SHA / 本地分支 / origin/<branch>；默认当前 HEAD。
        ref: Type.Optional(rebaseTargetParam),
      }),
      execute: async (_id, params) => gitResult(git.log(params.limit ?? 10, optionalWorktreePath(params.path), params.ref)),
    });
    pi.registerTool({
      name: "git_show",
      label: "Git show",
      executionMode: "parallel",
      description: "Read metadata and patch of one commit visible to this conversation (pinned HEAD history or a tracked origin/* branch). Requires a full 40- or 64-character SHA from git_log/git_branches; output is capped. Set statOnly=true to get only metadata and diffstat for large commits.",
      promptSnippet: "git_show: Inspect one commit by full SHA; use statOnly=true to avoid a long patch.",
      parameters: Type.Object({
        sha: iidSha,
        path: pathParam,
        // 可选：只要元信息与 diffstat，不返回逐行 patch，避免大提交刷屏。
        statOnly: Type.Optional(Type.Boolean()),
      }),
      execute: async (_id, params) => gitResult(git.show(params.sha, optionalWorktreePath(params.path), params.statOnly)),
    });
    pi.registerTool({
      name: "git_diff",
      label: "Git diff",
      executionMode: "parallel",
      description: "Show the uncommitted diff of the bound worktree against HEAD. Output is capped; optional path is a worktree:// URI or worktree-relative path.",
      promptSnippet: "git_diff: Inspect uncommitted worktree changes, optionally for one path.",
      parameters: Type.Object({ path: pathParam }),
      execute: async (_id, params) => gitResult(git.diff(optionalWorktreePath(params.path))),
    });
    pi.registerTool({
      name: "git_branches",
      label: "List Git branches",
      executionMode: "parallel",
      description: "List branches in the bound worktree and show the current HEAD. Set remote=true to also list origin/* tracking branches, which is useful before rebasing or merging onto an updated remote branch.",
      promptSnippet: "git_branches: List local branches; pass remote=true to see origin/* tracking branches.",
      parameters: Type.Object({
        // 可选：是否同时列出远端跟踪分支；默认只看本地，避免刷屏。
        remote: Type.Optional(Type.Boolean()),
      }),
      execute: async (_id, params) => gitResult(git.branches(params.remote === true)),
    });
  };
}
