import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../../errors.js";
import { redactModelFacingText, redactSensitiveText } from "../../redact.js";
import type { ExecStream, ExecutionBackend, ExecutionResult } from "./types.js";

/** 一条命令的流式事件；execId 即工具调用 ID，逐段追加输出，done 带终态。 */
export interface ExecDelta {
  execId: string;
  stream: ExecStream;
  chunk: string;
  done?: boolean;
  exitCode?: number | null;
  aborted?: boolean;
  reason?: string;
  truncated?: boolean;
}

/** 命令字符串最大字符数。 */
export const maxCommandCharacters = 4_096;

/**
 * run_command 只允许只读的 git 子命令；写入、推送、配置改写一律走受控 Git 工具。
 * 这里刻意不解析 shell，只做保守的标记扫描：宁可拒绝一条无害命令，也不能放过绕过。
 */
const readOnlyGitSubcommands = new Set([
  "blame", "branch", "cat-file", "check-ref-format", "describe", "diff", "for-each-ref",
  "grep", "log", "ls-files", "ls-tree", "merge-base", "name-rev", "rev-parse", "show", "status",
]);
/** 需要吞掉下一个参数才能找到子命令的 git 全局选项。 */
const gitOptionWithValue = /^(?:-c|-C|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix)$/i;
/** 其它 git 全局选项（含 --git-dir=... 与短选项组合）。 */
const gitOption = /^(?:--[a-z0-9-]+(?:=[^\s]*)?|-[a-z]{1,2})$/i;

/** 识别 git 可执行文件本身、带路径/扩展名的形式，以及被赋值给变量的别名。 */
function isGitExecutable(token: string, assignedNames: ReadonlySet<string>): boolean {
  const bare = token.replace(/^["'`$({]+|["'`$)}]+$/g, "").toLowerCase();
  if (bare === "git" || /(?:^|[\\/])git(?:\.exe)?$/.test(bare)) return true;
  const variable = bare.replace(/^\$/, "").replace(/^\{(.*)\}$/, "$1");
  return assignedNames.has(variable);
}

/** 拒绝自由命令里的 git 写入/推送/配置操作，返回给模型可读的失败原因。 */
function rejectCommitCommand(command: string): string | undefined {
  const assignedNames = new Set<string>();
  for (const match of command.matchAll(
    /(?:^|[\s;&|])([A-Za-z_][A-Za-z0-9_]*)=(?:"|')?git(?:\.exe)?(?:"|')?(?=[\s;&|]|$)/gi,
  )) {
    assignedNames.add(match[1]!.toLowerCase());
  }
  const tokens = command.split(/[\s"'`<>();&|]+/).filter(Boolean);
  for (let index = 0; index < tokens.length; index++) {
    if (!isGitExecutable(tokens[index]!, assignedNames)) continue;
    let cursor = index + 1;
    while (cursor < tokens.length) {
      const token = tokens[cursor]!;
      if (gitOptionWithValue.test(token)) {
        cursor += 2;
      } else if (gitOption.test(token)) {
        cursor += 1;
      } else {
        break;
      }
    }
    const subcommand = tokens[cursor]?.toLowerCase().replace(/^["'`]+|["'`]+$/g, "");
    if (subcommand && !readOnlyGitSubcommands.has(subcommand)) {
      return [
        "command: rejected",
        "reason: only read-only git inspection is allowed through run_command. Commits, history rewrites, pushes and git config changes must use the bound git tools (git_commit / git_publish) so the commit carries the user identity and attribution.",
        `command: ${previewCommand(command)}`,
      ].join("\n");
    }
  }
  return undefined;
}
/** 审计/过程展示里保留的命令前缀长度，避免把敏感值写进轨迹。 */
const commandPreviewChars = 240;

export interface RunCommandToolOptions {
  backend: ExecutionBackend;
  cwd: string;
  /** 项目镜像裸库路径；沙箱只读挂载以便 linked worktree 的 gitdir 可解析。 */
  mirrorPath?: string;
  /** 专用持久缓存目录；沙箱挂到 /corvex-cache。 */
  cachePath?: string;
  signal?: AbortSignal;
  /** 配置给出的超时/输出上限；工具参数只能进一步收紧，不能放宽。 */
  maxTimeoutMs: number;
  maxOutputBytes: number;
  /** 执行审计回调；由 Runner 传入以写入 audit_events。 */
  onExecuted?: (result: ExecutionResult) => void;
  /** 命令开始：把该命令的独立停止回调登记到 Runner，用于 UI 单命令停止。 */
  onExecStart?: (execId: string, stop: (reason: string) => void) => void;
  /** 命令结束：从 Runner 注销停止回调。 */
  onExecEnd?: (execId: string) => void;
  /** 命令输出增量与终态，供 SSE 终端实时展示。 */
  onExecDelta?: (delta: ExecDelta) => void;
}

/** 截断并脱敏命令，用于审计与展示。 */
export function previewCommand(command: string): string {
  const flat = command.replace(/\s+/g, " ").trim();
  const redacted = redactSensitiveText(flat);
  return redacted.length > commandPreviewChars ? `${redacted.slice(0, commandPreviewChars)}…` : redacted;
}

/**
 * 执行一次受控命令：独立 AbortController、单命令停止、流式终端、脱敏结果。
 * run_command 与技能命令共用这条链路，安全边界和配置上限完全一致。
 */
export async function executeBoundedCommand(
  options: RunCommandToolOptions,
  toolCallId: string,
  input: { command: string; timeoutMs?: number; maxOutputBytes?: number; cwd?: string; readonlyCwd?: boolean },
): Promise<string> {
  const rejected = rejectCommitCommand(input.command);
  if (rejected) return rejected;
  // 每条命令用自己的 AbortController：停止单条命令不能 abort 整个 turn 的 signal。
  // 但与 turn signal 关联，整轮取消时命令同样被 kill。
  const controller = new AbortController();
  const commandSignal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  options.onExecStart?.(toolCallId, (reason) => controller.abort(reason));
  const emit = (delta: ExecDelta) => {
    try { options.onExecDelta?.(delta); } catch (error) {
      console.warn("exec stream callback failed", { error: errorMessage(error) });
    }
  };
  let result: ExecutionResult;
  try {
    result = await options.backend.run(
      {
        command: input.command,
        cwd: input.cwd ?? options.cwd,
        ...(input.readonlyCwd ? { readonlyCwd: true } : {}),
        ...(options.mirrorPath ? { mirrorPath: options.mirrorPath } : {}),
        ...(options.cachePath ? { cachePath: options.cachePath } : {}),
        timeoutMs: Math.min(input.timeoutMs ?? options.maxTimeoutMs, options.maxTimeoutMs),
        maxOutputBytes: Math.min(input.maxOutputBytes ?? options.maxOutputBytes, options.maxOutputBytes),
      },
      commandSignal,
      (stream, text) => emit({ execId: toolCallId, stream, chunk: redactModelFacingText(text) }),
    );
  } finally {
    options.onExecEnd?.(toolCallId);
  }
  // 终态：chunk 为空，done=true；前端据此收起终端并把状态定为成功/失败/已停止。
  emit({
    execId: toolCallId,
    stream: "stdout",
    chunk: "",
    done: true,
    exitCode: result.exitCode,
    aborted: result.aborted,
    reason: result.reason,
    truncated: result.truncated,
  });
  options.onExecuted?.(result);
  return [
    `backend: ${result.backend}`,
    `command: ${previewCommand(result.command)}`,
    `exitCode: ${result.exitCode ?? "null"}${result.aborted ? ` (aborted${result.reason ? `: ${result.reason}` : ""})` : ""}`,
    `durationMs: ${result.durationMs}`,
    result.truncated ? "output: TRUNCATED" : "",
    "--- stdout ---",
    redactModelFacingText(result.stdout),
    "--- stderr ---",
    redactModelFacingText(result.stderr),
  ].filter(Boolean).join("\n");
}

/**
 * 注册 run_command：自由命令在受控后端执行，模型不接触 shell。
 * 只注册在显式启用 execution 的对话轮次里（由 pi.ts 按配置决定）。
 */
export function createExecutionExtension(options: RunCommandToolOptions): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.registerTool({
      name: "run_command",
      label: "Run command",
      executionMode: "sequential",
      description:
        `Run a command inside this conversation's pinned worktree via the ${options.backend.kind} backend. ` +
        "Shell syntax (pipes, redirects, &&) is supported; execution is isolated by the configured backend. " +
        "Use it to run typechecks, linters, tests or git inspection. " +
        `The command is limited to ${maxCommandCharacters} characters, a ${options.maxTimeoutMs}ms timeout and ${options.maxOutputBytes} output bytes. ` +
        "Output is redacted and bounded; report only what the tool actually returned. " +
        "Only read-only git inspection is allowed here: git commit, history rewrites, push and git config changes are rejected. Use git_commit or git_publish instead so commits carry the user identity and attribution.",
      promptSnippet:
        `run_command: Run a bounded command in the pinned worktree (${options.backend.kind} backend).`,
      parameters: Type.Object({
        command: Type.String({ minLength: 1, maxLength: maxCommandCharacters }),
        reason: Type.Optional(Type.String({ maxLength: 500 })),
        timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: options.maxTimeoutMs })),
        maxOutputBytes: Type.Optional(Type.Integer({ minimum: 1, maximum: options.maxOutputBytes })),
      }),
      execute: async (toolCallId, params) => {
        const body = await executeBoundedCommand(options, toolCallId, {
          command: params.command,
          ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
          ...(params.maxOutputBytes !== undefined ? { maxOutputBytes: params.maxOutputBytes } : {}),
        });
        return { content: [{ type: "text" as const, text: body }], details: {} };
      },
    });
  };
}
