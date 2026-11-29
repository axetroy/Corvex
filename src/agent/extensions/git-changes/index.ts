import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { branchNameParam, gitResult, iidSha, optionalNewBranchParam, rebaseTargetParam, text, type GitToolAdapter } from "../../git/common.js";

/** 变更写入：提交、写入会话 ref（push）与回滚，全部限定在当前对话。 */
export function createGitChangesExtension(
  git: GitToolAdapter,
  options: { allowGitWrites?: boolean; deniedMessage?: string } = {},
): (pi: ExtensionAPI) => void {
  const refused = () => text({
    allowed: false,
    reason: options.deniedMessage ??
      "The user did not explicitly ask to commit or push in this turn. Do not commit or push until they do; continue with local edits and inspection instead.",
  });
  return (pi) => {
    pi.registerTool({
      name: "git_commit",
      label: "Commit worktree changes",
      executionMode: "sequential",
      description: "Commit the current worktree changes with a message. Only available when the user's current message explicitly asks to commit; otherwise the call is refused. Inspect git_status and git_diff first. Commits are saved to this conversation's ref in the local mirror, not to a remote branch; a repeated commit with the same message usually means there is nothing new to save.",
      promptSnippet: "git_commit: Commit worktree changes to the conversation ref; do not repeat a commit with the same message.",
      parameters: Type.Object({ message: Type.String({ minLength: 1, maxLength: 2_000 }) }),
      execute: async (_id, params) => !options.allowGitWrites ? refused() : text(
        (await git.commit(params.message)) ?? {
          committed: false,
          reason: "the worktree is clean, so there are no new changes to commit. Do not call git_commit again with the same message; if git_status still shows differences after switching branches, rebase or merge the conversation ref instead.",
        },
      ),
    });
    pi.registerTool({
      name: "git_push",
      label: "Push commits to remote",
      executionMode: "sequential",
      description: "Push a commit to a named remote branch: the equivalent of `git push origin <sha>:refs/heads/<branch>`, fast-forward only. Only available when the user's current message explicitly asks to push; otherwise refused. sha defaults to the current HEAD. No force option and no arbitrary remote URL: a push that would rewrite the remote branch is rejected. If a rebase rewrote an already-pushed branch, pass newBranch to push the result to a fresh branch while leaving the old one untouched.",
      promptSnippet: "git_push: Fast-forward the current HEAD (or an explicit sha) to a remote branch; use newBranch after rewriting history.",
      parameters: Type.Object({
        branch: branchNameParam,
        // 省略时推送当前 HEAD，避免模型必须记住/拼接 SHA。
        sha: Type.Optional(iidSha),
        newBranch: optionalNewBranchParam,
      }),
      execute: async (_id, params) => !options.allowGitWrites
        ? refused()
        : gitResult(git.push(params.branch, params.sha, params.newBranch)),
    });
    pi.registerTool({
      name: "git_rebase",
      label: "Rebase current commits",
      executionMode: "sequential",
      description: "Rebase the current worktree commits onto a local or origin branch, or onto a full commit SHA. The worktree must be clean; conflicts abort automatically.",
      promptSnippet: "git_rebase: Rebase clean worktree commits onto a named branch or commit; conflicts are aborted.",
      parameters: Type.Object({ onto: rebaseTargetParam }),
      execute: async (_id, params) => gitResult(git.rebase(params.onto)),
    });
    pi.registerTool({
      name: "git_cherry_pick",
      label: "Cherry-pick a commit",
      executionMode: "sequential",
      description: "Apply one full commit SHA from this project's mirror onto the current worktree as a new commit. The worktree must be clean; conflicts abort automatically. Set appendSource=true to add a '(cherry picked from ...)' line to the commit message for auditability.",
      promptSnippet: "git_cherry_pick: Apply one known commit; appendSource=true records the source SHA in the message.",
      parameters: Type.Object({
        sha: iidSha,
        // 可选：在提交信息末尾附加来源 SHA，便于追溯 picked commit 的原始来源。
        appendSource: Type.Optional(Type.Boolean()),
      }),
      execute: async (_id, params) => gitResult(git.cherryPick(params.sha, params.appendSource)),
    });
    pi.registerTool({
      name: "git_revert",
      label: "Revert a commit",
      executionMode: "sequential",
      description: "Undo one commit by adding a new revert commit in the bound worktree. Requires a full SHA from git_log; history is never rewritten.",
      promptSnippet: "git_revert: Revert one full SHA with a new commit; never rewrite history.",
      parameters: Type.Object({ sha: iidSha }),
      execute: async (_id, params) => gitResult(git.revert(params.sha)),
    });
  };
}
