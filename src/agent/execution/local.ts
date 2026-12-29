import { spawn, type ChildProcess } from "node:child_process";
import { spawnBestEffort } from "./spawn-safe.js";
import { errorMessage } from "../../errors.js";
import { formatTimeout } from "../timeout.js";
import type { ExecChunkCallback, ExecutionBackend, ExecutionRequest, ExecutionResult } from "./types.js";

/** 本地后端：在 worktree 里执行自由命令，env 白名单，超时与输出上限。仅限开发，不是安全边界。 */
export class LocalExecutionBackend implements ExecutionBackend {
  readonly kind = "local" as const;

  async run(request: ExecutionRequest, signal?: AbortSignal, onChunk?: ExecChunkCallback): Promise<ExecutionResult> {
    const startedAt = Date.now();
    const env = sanitizeEnv();
    // 本地后端直接跑在宿主上，无法像沙箱那样挂载目录；用 TMPDIR/TMP 让工具把临时文件写进会话目录。
    if (request.tmpPath) {
      env.TMPDIR = request.tmpPath;
      env.TMP = request.tmpPath;
    }
    return new Promise<ExecutionResult>((resolve) => {
      // POSIX 上用 bash + pipefail，与沙箱后端一致；Windows 无 bash，沿用系统 shell。
      const windows = process.platform === "win32";
      const command = windows ? request.command : "bash";
      const args = windows ? [] : ["-o", "pipefail", "-c", request.command];
      const child: ChildProcess = spawn(command, args, {
        cwd: request.cwd,
        env,
        shell: windows,
        stdio: ["ignore", "pipe", "pipe"],
        // 独立进程组，便于超时/取消时整组 kill。
        detached: !windows,
      });
      let stdout = "";
      let stderr = "";
      let truncated = false;
      let settled = false;
      const append = (which: "stdout" | "stderr", chunk: Buffer) => {
        const budget = request.maxOutputBytes - Buffer.byteLength(stdout) - Buffer.byteLength(stderr);
        if (budget <= 0) {
          truncated = true;
          return;
        }
        // 截断可能落在多字节 UTF-8 字符中间：回退到最后一个完整字符末尾，
        // 否则 toString("utf8") 会把残缺字节替换成 U+FFFD，丢失数据语义。
        let piece = chunk.subarray(0, budget);
        if (piece.length < chunk.length) {
          // 回退到最后一个完整字符末尾：从最后一字节起找到其所属字符的起点 s，
          // 若该字符在 piece 内字节不足 charLen，说明被切，裁到 s。
          let end = piece.length;
          let s = end - 1;
          while (s > 0 && (piece[s] & 0xc0) === 0x80) s -= 1;
          const lead = piece[s] ?? 0;
          const charLen = (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : (lead & 0xf8) === 0xf0 ? 4 : 1;
          if (s + charLen > end) end = s;
          piece = piece.subarray(0, end);
          truncated = true;
        }
        const text = piece.toString("utf8");
        if (which === "stdout") stdout += text;
        else stderr += text;
        // 脱敏后推送增量，前端终端逐段追加；超限时后续 chunk 不再产生。
        if (text) onChunk?.(which, text);
      };
      child.stdout?.on("data", (chunk: Buffer) => append("stdout", chunk));
      child.stderr?.on("data", (chunk: Buffer) => append("stderr", chunk));
      let abortReason: string | undefined;
      const timer = setTimeout(() => {
        abortReason = `timeout after ${formatTimeout(request.timeoutMs)}`;
        kill(child);
      }, request.timeoutMs);
      const onSignal = () => {
        // signal.reason 由停止按钮写入（USER_STOPPED_REASON），整轮取消时可能是 AbortError。
        abortReason = typeof signal?.reason === "string" && signal.reason
          ? signal.reason
          : "cancelled";
        kill(child);
      };
      signal?.addEventListener("abort", onSignal, { once: true });
      const finish = (exitCode: number | null, error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onSignal);
        if (error && !abortReason) stderr += `\n[execution error: ${errorMessage(error)}]`;
        resolve({
          command: request.command,
          backend: this.kind,
          exitCode,
          stdout,
          stderr,
          truncated,
          durationMs: Date.now() - startedAt,
          aborted: abortReason !== undefined,
          ...(abortReason ? { reason: abortReason } : {}),
        });
      };
      child.on("error", (error) => finish(null, error));
      child.on("close", (code) => finish(abortReason ? null : code));
    });
  }
}

/** env 白名单：剥离凭据/代理/Git 注入类变量，只保留命令运行所需的最小集合。 */
function sanitizeEnv(): NodeJS.ProcessEnv {
  const allow = new Set([
    "PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "TZ",
    // 不继承 NODE_ENV：与沙箱一致，避免主进程的 production 让命令安装时跳过 devDependencies。
    "CI", "NODE_PATH", "USER", "LOGNAME", "SHELL", "TERM",
  ]);
  const env: NodeJS.ProcessEnv = {};
  for (const key of allow) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  env.HOME = process.env.TMPDIR ?? "/tmp";
  return env;
}

/** 超时/取消时杀掉整棵进程树：POSIX 用负 PID，Windows 需要 taskkill /T。 */
function kill(child: ChildProcess): void {
  if (child.killed || child.exitCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGKILL");
    } else if (child.pid) {
      spawnBestEffort("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    // 进程可能已退出。
  }
}
