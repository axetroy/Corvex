import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createGitChangesExtension } from "../git-changes/index.js";
import { createGitInspectExtension } from "../git-inspect/index.js";
import { createGitWorkspaceExtension } from "../git-workspace/index.js";
import type { GitToolAdapter } from "../../git/common.js";

export type { GitToolAdapter } from "../../git/common.js";

/** 把 Git 工具集一次性注册到 Pi 会话：检查、worktree 操作与变更写入。 */
export function createGitExtension(
  git: GitToolAdapter,
  options: { allowGitWrites?: boolean; deniedMessage?: string } = {},
): (pi: ExtensionAPI) => void {
  return (pi) => {
    createGitInspectExtension(git)(pi);
    createGitWorkspaceExtension(git)(pi);
    createGitChangesExtension(git, options)(pi);
  };
}
