import { Type } from "typebox";
import { toWorktreeRelative, virtualizeError } from "../fs/virtual-path.js";
import type { GitCommitLogResult, GitWorkspaceStatus } from "../../git/manager.js";
import { branchNamePatternSource, maxBranchNameLength } from "../../git/refs.js";

/**
 * Git 工具适配器：所有实现都绑定当前会话的项目与 worktree，
 * 不接受任意仓库 URL、任意远端、任意分支或强制推送。
 */
export interface GitToolAdapter {
  status(): Promise<GitWorkspaceStatus>;
  /** ref 可选：完整 SHA / 本地分支 / origin/<branch>；默认读当前 HEAD。 */
  log(limit: number, path?: string, ref?: string): Promise<GitCommitLogResult>;
  /** statOnly=true 时只返回元信息与 diffstat，不返回逐行 patch。 */
  show(sha: string, path?: string, statOnly?: boolean): Promise<{ sha: string; output: string; truncated: boolean }>;
  diff(path?: string): Promise<{ diff: string; truncated: boolean }>;
  /** 准备/重建当前绑定快照的 worktree（对应 clone）。 */
  clone(): Promise<{ path: string; headSha: string }>;
  /** remote=true 时同时列出 origin/* 跟踪分支。 */
  branches(remote?: boolean): Promise<{ branches: string[]; head: string }>;
  /** 可选 startPoint：完整 SHA 或可见分支；默认当前 HEAD。 */
  createBranch(name: string, startPoint?: string): Promise<{ name: string; sha: string }>;
  switchBranch(name: string): Promise<{ name: string; sha: string }>;
  checkout(name: string): Promise<{ name: string; sha: string; fromRemote: boolean }>;
  /** 从已配置的本地镜像抓取对象；不自动改变固定快照。 */
  pull(): Promise<{ sha: string; fetched: boolean }>;
  /** 从 GitLab 刷新镜像里的远端分支指针，供 rebase/merge 使用。 */
  sync(): Promise<{ projectId: number; branches: string[] }>;
  /**
   * 合并已知 ref：no-ff（默认）始终生成合并提交；ff-only 只允许快进，适合已发布分支。
   */
  merge(ref: string, mode?: "no-ff" | "ff-only"): Promise<{ sha: string; ref: string }>;
  commit(message: string): Promise<{ sha: string; paths: string[] } | undefined>;
  /** 把当前改动写入项目镜像里的会话 ref；没有远端推送或强制更新。 */
  push(): Promise<{ ref: string; sha: string } | undefined>;
  /**
   * 把镜像中已有的提交快进推到 GitLab 具名分支；需要用户明确要求与写令牌。
   * newBranch 用于 rebase 改写历史后发布到全新分支，原 branch 保持不动。
   */
  pushBranch(sha: string, branch: string, newBranch?: string): Promise<{ branch: string; sha: string }>;
  /** 一步保存当前改动并快进推送到 GitLab 分支，不需要在工具之间传递 SHA。 */
  publish(branch: string, message?: string, newBranch?: string): Promise<{ branch: string; sha: string; committed: boolean }>;
  revert(sha: string): Promise<{ sha: string; revertedSha: string }>;
  /** 变基到指定本地分支/完整提交；只接受已存在的目标，冲突时自动中止。 */
  rebase(onto: string): Promise<{ sha: string; onto: string }>;
  /** 把镜像中的提交摘到当前 worktree；冲突时自动中止。 */
  /** appendSource=true 时在提交信息中附加来源 SHA（-x），便于审计。 */
  cherryPick(sha: string, appendSource?: boolean): Promise<{ sha: string; pickedSha: string }>;
}

export const iidSha = Type.String({
  minLength: 40,
  maxLength: 64,
  pattern: "^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$",
});
export const limitParam = Type.Optional(Type.Integer({ minimum: 1, maximum: 50 }));
export const pathParam = Type.Optional(Type.String({ minLength: 1, maxLength: 4096 }));
export const branchNameParam = Type.String({
  minLength: 1,
  maxLength: maxBranchNameLength,
  pattern: branchNamePatternSource,
});
/**
 * 可选的新分支名：rebase 改写了已发布提交的 SHA 后，用它把结果发布到一个全新的分支，
 * 原分支保持不变。绝不使用强推；新分支必须不存在。
 */
export const optionalNewBranchParam = Type.Optional(Type.String({
  minLength: 1,
  maxLength: maxBranchNameLength,
  pattern: branchNamePatternSource,
}));
/** 变基目标：完整提交 SHA 或本地/远端跟踪分支名。 */
export const rebaseTargetParam = Type.String({
  minLength: 1,
  maxLength: maxBranchNameLength,
  pattern: `^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64}|${branchNamePatternSource.slice(1, -1)})$`,
});

/** git 工具统一入口：路径走虚拟协议，异常统一脱敏后再交给模型。 */
export function optionalWorktreePath(value: string | undefined): string | undefined {
  return value === undefined ? undefined : toWorktreeRelative(value);
}

/** 包装 git 调用，避免 spawn/stderr 里的宿主机绝对路径进入模型上下文。 */
export async function gitResult(action: Promise<unknown>) {
  try {
    return text(await action);
  } catch (error) {
    throw new Error(virtualizeError(error, []), { cause: error });
  }
}

export function text(value: unknown): { content: { type: "text"; text: string }[]; details: Record<string, never> } {
  // JSON.stringify(undefined) 返回 undefined，会让工具结果里出现没有 text 的 content 项，
  // Pi SDK 在拼装下一条请求时读取 text.length 就会崩溃；这里统一落到 "null"。
  return { content: [{ type: "text", text: JSON.stringify(value ?? null) }], details: {} };
}
