import { setTimeout as delay } from "node:timers/promises";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../../../errors.js";
import { redactModelFacingText, redactSensitiveText } from "../../../redact.js";
import type { ExecStream, ExecutionBackend, ExecutionResult } from "../../execution/types.js";
import type { DetachedJobStore } from "../../execution/detached.js";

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

/** 脚本解释器：通过这些解释器执行的脚本文件内容无法被 git 写入禁令扫描，故拒绝执行脚本文件。 */
const scriptInterpreters = new Set([
  "bash", "sh", "zsh", "dash", "ksh",
  "python", "python3", "python2",
  "node", "nodejs",
  "ruby", "perl", "php",
]);

/** 判断 token 是否看起来像脚本文件路径：含路径分隔符、以 ./ 或 ../ 开头、或含常见脚本扩展名。 */
function looksLikeScriptFile(token: string): boolean {
  const bare = token.replace(/^["'`]+|["'`]+$/g, "");
  return bare.includes("/") || bare.startsWith("./") || bare.startsWith("../") ||
    /\.(sh|bash|zsh|py|pyw|js|ts|rb|pl|php)$/i.test(bare);
}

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
  // 移除 shell obfuscation 字符（引号、反斜杠），防止 g'i't / g\it 等绕过 git 命令检查。
  // 仅用于命令扫描，不影响实际执行的 command 字符串。
  const deobfuscated = command.replace(/["'`\\]/g, "");
  const tokens = deobfuscated.split(/[\s<>();&|]+/).filter(Boolean);
  // 检查是否通过脚本解释器执行脚本文件：脚本内容无法被 git 写入禁令扫描，
  // 一经发现解释器后跟脚本文件路径，直接拒绝。
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!.toLowerCase();
    if (!scriptInterpreters.has(token)) continue;
    // 解释器后的第一个非选项参数若是脚本文件路径，拒绝执行。
    for (let j = index + 1; j < tokens.length; j++) {
      const arg = tokens[j]!;
      if (arg.startsWith("-")) continue;
      if (looksLikeScriptFile(arg)) {
        return [
          "command: rejected",
          "reason: running scripts through an interpreter is not allowed through run_command, because script contents cannot be scanned for git write operations. Use direct commands instead.",
          `command: ${previewCommand(command)}`,
        ].join("\n");
      }
      break;
    }
  }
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
        "reason: only read-only git inspection is allowed through run_command. Commits, history rewrites, pushes and git config changes must use the bound git tools (git_commit / git_push) so the commit carries the user identity and attribution.",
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
  /** 归属会话；后台任务据此隔离，避免结果注入其它会话。 */
  conversationId?: string;
  /** 项目镜像裸库路径；沙箱只读挂载以便 linked worktree 的 gitdir 可解析。 */
  mirrorPath?: string;
  /** 专用持久缓存目录；沙箱挂到 /corvex-cache。 */
  cachePath?: string;
  /** 会话级临时目录；沙箱挂到 /tmp，使同一会话的多条命令共享临时文件。 */
  tmpPath?: string;
  /** 会话临时目录的字节上限，超出时清空并提示模型。 */
  tmpMaxBytes?: number;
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
  /** 后台执行存储；提供时 run_command 可用 background 参数启动长命令。 */
  detached?: DetachedJobStore;
}

/** 截断并脱敏命令，用于审计与展示。 */
export function previewCommand(command: string): string {
  const flat = command.replace(/\s+/g, " ").trim();
  const redacted = redactSensitiveText(flat);
  return redacted.length > commandPreviewChars ? `${redacted.slice(0, commandPreviewChars)}…` : redacted;
}

/** 命令执行结果：工具正文与是否应标记为失败，调用方据此设置 `isError`。 */
export interface BoundedCommandResult {
  text: string;
  /** 非 0 退出、被中止或被拒绝时为 true。 */
  failed: boolean;
}

/** 递归统计目录字节数；单文件 stat 失败时忽略，避免临时文件被并发删除导致整轮失败。 */
async function directoryBytes(path: string): Promise<number> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      const child = join(path, String(entry.name));
      if (entry.isDirectory()) total += await directoryBytes(child);
      else if (entry.isFile()) total += (await stat(child).catch(() => ({ size: 0 }))).size;
    }
    return total;
  } catch {
    return 0;
  }
}

/**
 * 目录大小的短期缓存：避免每条命令前都递归遍历整棵 tmp 树（文件多时 O(N) 延迟）。
 * 上限检查是 best-effort，允许短时滞后；清空后会把缓存重置为 0。
 */
const tmpSizeCache = new Map<string, { bytes: number; at: number }>();
const tmpSizeCacheTtlMs = 10_000;
/** 缓存条目上限；会话临时目录路径随会话增长，超过上限时顺带清理过期项。 */
const tmpSizeCacheMaxEntries = 1_000;

async function directoryBytesCached(conversationId: string, path: string): Promise<number> {
  const key = `${conversationId}:${path}`;
  const cached = tmpSizeCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < tmpSizeCacheTtlMs) return cached.bytes;
  const bytes = await directoryBytes(path);
  tmpSizeCache.set(key, { bytes, at: now });
  // 防止跨会话长期增长：超过上限时删除所有已过期条目，仍超则丢弃最早写入的。
  if (tmpSizeCache.size > tmpSizeCacheMaxEntries) {
    for (const [key, entry] of tmpSizeCache) {
      if (now - entry.at >= tmpSizeCacheTtlMs) tmpSizeCache.delete(key);
    }
    if (tmpSizeCache.size > tmpSizeCacheMaxEntries) {
      for (const key of tmpSizeCache.keys()) {
        if (tmpSizeCache.size <= tmpSizeCacheMaxEntries) break;
        tmpSizeCache.delete(key);
      }
    }
  }
  return bytes;
}

/**
 * 会话级临时目录没有 tmpfs 的硬性上限，执行前检查大小，超限则清空并给出提示。
 * 返回给模型的提示文本（为空表示无需提示）。
 */
async function guardSessionTmp(options: RunCommandToolOptions): Promise<string> {
  const path = options.tmpPath;
  const limit = options.tmpMaxBytes;
  if (!path || !limit || limit <= 0) return "";
  await mkdir(path, { recursive: true, mode: 0o750 }).catch(() => undefined);
  if (await directoryBytesCached(options.conversationId ?? "", path) <= limit) return "";
  await rm(path, { recursive: true, force: true }).catch(() => undefined);
  await mkdir(path, { recursive: true, mode: 0o750 }).catch(() => undefined);
  tmpSizeCache.set(`${options.conversationId}:${path}`, { bytes: 0, at: Date.now() });
  return `notice: session temporary directory exceeded the size limit and was cleared; files written to /tmp in earlier commands are gone. Store cross-command data in /workspace or /corvex-cache instead.`;
}

/**
 * 执行一次受控命令：独立 AbortController、单命令停止、流式终端、脱敏结果。
 * run_command 与技能命令共用这条链路，安全边界和配置上限完全一致。
 */
export async function executeBoundedCommand(
  options: RunCommandToolOptions,
  toolCallId: string,
  input: { command: string; timeoutMs?: number; maxOutputBytes?: number; cwd?: string; readonlyCwd?: boolean; skipCommitGuard?: boolean },
): Promise<BoundedCommandResult> {
  if (!input.skipCommitGuard) {
    const rejected = rejectCommitCommand(input.command);
    if (rejected) return { text: rejected, failed: true };
  }
  const tmpNotice = await guardSessionTmp(options);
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
  // 流式脱敏的 trailing tail：前一块末尾若恰好截在敏感 token（如 Bearer <token>）中间，
  // 下一块开头是 token 延续，将两块拼接再脱敏，避免凭证跨 chunk 泄露。tail 很短，
  // 不太可能自行构成完整敏感模式，故假设其脱敏后长度不变，可安全切分。
  let tail = "";
  const redactAndEmit = (stream: "stdout" | "stderr", text: string) => {
    const combined = tail + text;
    const redacted = redactModelFacingText(combined);
    const cut = Math.min(tail.length, redacted.length);
    emit({ execId: toolCallId, stream, chunk: redacted.slice(cut) });
    tail = combined.slice(-200);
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
        ...(options.tmpPath ? { tmpPath: options.tmpPath } : {}),
        timeoutMs: Math.min(input.timeoutMs ?? options.maxTimeoutMs, options.maxTimeoutMs),
        maxOutputBytes: Math.min(input.maxOutputBytes ?? options.maxOutputBytes, options.maxOutputBytes),
      },
      commandSignal,
      (stream, text) => redactAndEmit(stream, text),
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
  const lines = [
    `backend: ${result.backend}`,
    `command: ${previewCommand(result.command)}`,
    `exitCode: ${result.exitCode ?? "null"}${result.aborted ? ` (aborted${result.reason ? `: ${result.reason}` : ""})` : ""}`,
    `durationMs: ${result.durationMs}`,
    result.truncated ? "output: TRUNCATED" : "",
    "--- stdout ---",
    redactModelFacingText(result.stdout),
    "--- stderr ---",
    redactModelFacingText(result.stderr),
  ];
  if (tmpNotice) lines.unshift(tmpNotice, "");
  return {
    text: lines.filter(Boolean).join("\n"),
    failed: result.aborted || result.exitCode !== 0,
  };
}

/**
 * 注册 run_command：自由命令在受控后端执行，模型不接触 shell。
 * 只注册在显式启用 execution 的对话轮次里（由 pi.ts 按配置决定）。
 */
/** 把后台命令快照格式化成模型可读的有界文本。 */
function formatDetachedJob(job: {
  jobId: string;
  status: string;
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  truncated: boolean;
  reason?: string;
}): string {
  return [
    `jobId: ${job.jobId}`,
    `status: ${job.status}`,
    `exitCode: ${job.exitCode ?? "null"}${job.reason ? ` (${job.reason})` : ""}`,
    `durationMs: ${job.durationMs}`,
    job.truncated ? "output: TRUNCATED" : "",
    "--- stdout ---",
    redactModelFacingText(job.stdout),
  ].filter(Boolean).join("\n");
}

/**
 * 注册 run_command 与 wait_exec：前者可在受控后端同步执行，或对长命令启用
 * background 模式立刻返回 jobId；后者轮询后台命令结果。两者共用命令白名单与上限。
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
        "Set background=true for long builds/tests that may exceed the timeout; the call returns a jobId immediately and you later call wait_exec for the result. " +
        "Output is redacted and bounded; report only what the tool actually returned. " +
        "A non-zero exit code marks the tool as failed — do not claim success from stdout alone. " +
        "Pipelines use bash with pipefail: a failure in any stage fails the whole command. " +
        "Persistence across commands: /workspace (the pinned worktree, writable) and /tmp (session-scoped temporary files) and /corvex-cache (shared package caches) survive between commands; other container paths are recreated for every command, so never install packages system-wide or write outside those mounts. " +
        "Only read-only git inspection is allowed here: git commit, history rewrites, push and git config changes are rejected. Use git_commit or git_push instead so commits carry the user identity and attribution.",
      promptSnippet:
        `run_command: Run a bounded command in the pinned worktree (${options.backend.kind} backend); background=true for long jobs.`,
      parameters: Type.Object({
        command: Type.String({ minLength: 1, maxLength: maxCommandCharacters }),
        reason: Type.Optional(Type.String({ maxLength: 500 })),
        timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: options.maxTimeoutMs })),
        maxOutputBytes: Type.Optional(Type.Integer({ minimum: 1, maximum: options.maxOutputBytes })),
        background: Type.Optional(Type.Boolean()),
      }),
      execute: async (toolCallId, params) => {
        const rejected = rejectCommitCommand(params.command);
        if (rejected) return { content: [{ type: "text" as const, text: rejected }], details: {}, isError: true };
        if (params.background) {
          if (!options.detached || options.backend.kind !== "local") {
            return { content: [{ type: "text" as const, text:
              "background execution is only available with the local execution backend; with the sandbox backend keep the command within its timeout." }], details: {}, isError: true };
          }
          const tmpNotice = await guardSessionTmp(options);
          const job = await options.detached.start(
            params.command,
            options.cwd,
            Math.min(params.maxOutputBytes ?? options.maxOutputBytes, options.maxOutputBytes),
            options.conversationId,
          );
          // 注册单命令停止回调：UI 可停止该后台 job，并与 turn signal 关联。
          options.onExecStart?.(toolCallId, () => {
            void options.detached?.stop(job.jobId);
          });
          // 异步监控 job 完成：补齐 onExecEnd / onExecuted（审计）与 done 事件，不与主返回阻塞。
          void (async () => {
            try {
              while (true) {
                if (options.signal?.aborted) break;
                const snapshot = await options.detached!.poll(job.jobId);
                if (!snapshot || snapshot.status !== "running") break;
                await new Promise((resolve) => setTimeout(resolve, 500));
              }
              const final = await options.detached!.poll(job.jobId);
              const result: ExecutionResult = {
                command: params.command,
                backend: options.backend.kind,
                exitCode: final?.exitCode ?? null,
                stdout: final?.stdout ?? "",
                stderr: "",
                truncated: final?.truncated ?? false,
                durationMs: final?.durationMs ?? 0,
                aborted: final?.status === "stopped",
                ...(final?.reason ? { reason: final.reason } : {}),
              };
              options.onExecEnd?.(toolCallId);
              options.onExecuted?.(result);
              try {
                options.onExecDelta?.({
                  execId: toolCallId,
                  stream: "stdout",
                  chunk: "",
                  done: true,
                  ...(result.aborted ? { reason: result.reason } : {}),
                });
              } catch (error) {
                console.warn("exec background done notice failed", { error: errorMessage(error) });
              }
            } catch (error) {
              console.warn("background job monitor failed", { jobId: job.jobId, error: errorMessage(error) });
            }
          })();
          const noticeLines: string[] = [];
          if (tmpNotice) noticeLines.push(tmpNotice);
          noticeLines.push(`background job ${job.jobId} started: ${previewCommand(params.command)}`);
          noticeLines.push("Call wait_exec with this jobId to collect the result; you may do other work first.");
          return { content: [{ type: "text" as const, text: noticeLines.join("\n") }], details: {} };
        }
        const result = await executeBoundedCommand(options, toolCallId, {
          command: params.command,
          ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
          ...(params.maxOutputBytes !== undefined ? { maxOutputBytes: params.maxOutputBytes } : {}),
        });
        return {
          content: [{ type: "text" as const, text: result.text }],
          details: {},
          ...(result.failed ? { isError: true as const } : {}),
        };
      },
    });
    pi.registerTool({
      name: "wait_exec",
      label: "Wait for background command",
      executionMode: "sequential",
      description:
        "Poll a background command started with run_command(background=true). Returns the bounded output when it finishes; if it is still running when the wait timeout elapses, returns the current output and the job stays running.",
      promptSnippet: "wait_exec: Collect the result of a background run_command job.",
      parameters: Type.Object({
        jobId: Type.String({ minLength: 1, maxLength: 36 }),
        timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: options.maxTimeoutMs })),
      }),
      execute: async (_toolCallId, params) => {
        if (!options.detached) {
          return { content: [{ type: "text" as const, text: "background execution is not available" }], details: {} };
        }
        const deadline = Date.now() + (params.timeoutMs ?? options.maxTimeoutMs);
        let job = await options.detached.poll(params.jobId);
        // 后台 job 按会话隔离：jobId 属于其它会话时按不存在处理，避免读取或
        // 标记通知他人的命令结果；旧版无归属元数据保持兼容。
        if (job && job.conversationId && options.conversationId && job.conversationId !== options.conversationId) {
          job = undefined;
        }
        if (!job) {
          return { content: [{ type: "text" as const, text: `unknown jobId: ${params.jobId}` }], details: {} };
        }
        while (job.status === "running" && Date.now() < deadline) {
          try {
            await delay(250, undefined, { signal: options.signal });
          } catch {
            // turn 被取消：不再轮询，也不标记通知，避免结果被注入已取消的轮次。
            return { content: [{ type: "text" as const, text: `wait_exec for ${params.jobId} was cancelled` }], details: {} };
          }
          job = await options.detached.poll(params.jobId);
          if (!job) break;
        }
        if (!job) {
          return { content: [{ type: "text" as const, text: `job ${params.jobId} disappeared` }], details: {} };
        }
        // 已结束：标记通知并清理文件，避免下一轮再次自动注入同一结果。
        if (job.status !== "running") await options.detached.markNotified(params.jobId);
        const text = job.status === "running"
          ? `${formatDetachedJob(job)}\nstill running; call wait_exec again later.`
          : formatDetachedJob(job);
        return { content: [{ type: "text" as const, text }], details: {} };
      },
    });
  };
}
