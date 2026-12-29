import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open, mkdir, readdir, readFile, writeFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../../errors.js";
import { spawnBestEffort } from "./spawn-safe.js";

/** Linux 下读取 /proc/<pid>/stat 的 starttime（第 22 字段，时钟滴答数），用于 stop() 前验证 PID 未被重用。 */
function readProcStarttime(pid: number): number | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.split(/\s+/);
    // /proc/pid/stat 格式：pid (comm) state ppid pgrp session tty_nr ... starttime(第22字段)
    // 由于 comm 可能包含空格，需从右侧解析；starttime 是第 22 个字段（1-based），即索引 21（0-based，在去掉 pid 和 comm 后）
    // 更简单的方式：最后 14 个字段固定，starttime 是倒数第 14 个
    const tailFields = fields.slice(fields.length - 14);
    const starttime = Number(tailFields[1]); // starttime 是倒数第 14 个字段中的第 2 个
    return Number.isFinite(starttime) ? starttime : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 脱离前台等待的命令执行：长构建/测试超时后不必被 kill，模型可以先做别的，
 * 再用 wait_exec 取结果。输出落盘，因此进程重启后也能查询已启动的 job。
 *
 * 安全边界与同步 run_command 一致：命令仍来自受控工具参数，只在这里换执行方式；
 * 本地后端本身不是沙箱，沙箱后端不提供该能力（见 tool.ts 的显式拒绝）。
 */

export type DetachedJobStatus = "running" | "completed" | "stopped";

interface DetachedJobMeta {
  jobId: string;
  /** 归属会话；用于按会话清理与避免把结果注入其它会话。旧文件可能缺失。 */
  conversationId?: string;
  command: string;
  cwd: string;
  pid: number | undefined;
  startedAt: string;
  maxOutputBytes: number;
  status: DetachedJobStatus;
  exitCode: number | null;
  reason?: string;
  /** 结果是否已作为完成通知注入过后续轮次，避免重复提醒。 */
  notified?: boolean;
  /** 输出是否已因达到 maxOutputBytes 被截断。 */
  truncated?: boolean;
  /** Linux 下 /proc/<pid>/stat 的 starttime，用于 stop() 前验证 PID 未被 OS 重用，避免误杀无关进程组。 */
  procStarttime?: number;
}

export interface DetachedJobSnapshot {
  jobId: string;
  conversationId?: string;
  command: string;
  status: DetachedJobStatus;
  exitCode: number | null;
  stdout: string;
  truncated: boolean;
  durationMs: number;
  reason?: string;
}

/** env 白名单，与 local.ts 保持一致：不注入凭据或代理变量。 */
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

export class DetachedJobStore {
  private readonly children = new Map<string, ChildProcess>();
  /** 被跟踪的子进程结束并写回状态后 resolve，供 poll 等待真实的 exitCode。 */
  private readonly settled = new Map<string, Promise<void>>();
  /** 已被用户停止的 job，避免 close/error 竞争把 stopped 覆盖成 completed。 */
  private readonly stopped = new Set<string>();

  constructor(private readonly root: string) {
    // 进程退出时杀掉所有 tracked 子进程，避免留下孤儿。
    const exitHandler = () => {
      void this.killAllTrackedChildren();
    };
    process.on("SIGTERM", exitHandler);
    process.on("SIGINT", exitHandler);
  }

  private metaPath(jobId: string): string {
    return join(this.root, `${jobId}.json`);
  }

  private outputPath(jobId: string): string {
    return join(this.root, `${jobId}.out`);
  }

  /** 启动一条脱离进程；stdout 与 stderr 合并写入输出文件，保留有界字节。 */
  async start(
    command: string, cwd: string, maxOutputBytes: number, conversationId?: string,
  ): Promise<DetachedJobSnapshot> {
    await mkdir(this.root, { recursive: true, mode: 0o750 });
    const jobId = randomUUID();
    const file = await open(this.outputPath(jobId), "w", 0o600);
    let child: ChildProcess;
    let writtenBytes = 0;
    let truncated = false;
    const appendOutput = async (chunk: Buffer) => {
      if (truncated) return;
      const remaining = maxOutputBytes - writtenBytes;
      if (remaining <= 0) {
        truncated = true;
        await persist({ truncated: true });
        return;
      }
      const piece = chunk.subarray(0, remaining);
      writtenBytes += piece.length;
      // 对同一文件句柄的 write 调用由 Node.js 按顺序执行，无需 await 即可保证顺序。
      void file.write(piece);
    };
    try {
      child = spawn(command, {
        cwd,
        env: sanitizeEnv(),
        shell: true,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      // spawn 失败时回收输出文件 FD，避免泄漏；jobId 尚未登记，直接抛出。
      await file.close().catch(() => undefined);
      throw error;
    }
    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);
    child.on("close", () => {
      void file.close().catch(() => undefined);
    });
    const meta: DetachedJobMeta = {
      jobId,
      ...(conversationId ? { conversationId } : {}),
      command,
      cwd,
      pid: child.pid,
      startedAt: new Date().toISOString(),
      maxOutputBytes,
      status: "running",
      exitCode: null,
      ...(child.pid ? { procStarttime: readProcStarttime(child.pid) } : {}),
    };
    await writeFile(this.metaPath(jobId), JSON.stringify(meta), { mode: 0o600 });
    this.children.set(jobId, child);
    const persist = async (update: Partial<DetachedJobMeta>) => {
      Object.assign(meta, update);
      try {
        await writeFile(this.metaPath(jobId), JSON.stringify(meta), { mode: 0o600 });
      } catch (error) {
        console.warn("detached job state could not be persisted", { jobId, error: errorMessage(error) });
      }
    };
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    this.settled.set(jobId, settled);
    const clearSettled = () => {
      this.settled.delete(jobId);
      this.stopped.delete(jobId);
    };
    child.on("error", (error) => {
      if (this.stopped.has(jobId) || meta.status === "stopped") return;
      void persist({ status: "stopped", reason: errorMessage(error) }).finally(() => {
        settle();
        clearSettled();
      });
    });
    child.on("close", (code) => {
      this.children.delete(jobId);
      void file.close().catch(() => undefined);
      if (this.stopped.has(jobId) || meta.status === "stopped") return;
      void persist({ status: "completed", exitCode: code }).finally(() => {
        settle();
        clearSettled();
      });
    });
    // 不调用 child.unref()，避免 Node 进程在子进程仍在运行时退出而留下孤儿。
    // 进程退出时由下方的 SIGTERM/SIGINT 监听器统一杀掉 tracked 子进程。
    return this.snapshot(jobId, meta);
  }

  /** 进程退出时杀掉所有 tracked 子进程，避免留下孤儿。 */
  private async killAllTrackedChildren(): Promise<void> {
    await Promise.all(
      [...this.children.entries()].map(async ([jobId, child]) => {
        try {
          if (process.platform !== "win32" && child.pid) {
            process.kill(-child.pid, "SIGKILL");
          } else if (child.pid) {
            spawnBestEffort("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
          }
        } catch {
          // 忽略错误，进程可能已退出。
        }
        // 将对应 job 标记为 stopped
        try {
          const meta = JSON.parse(await readFile(this.metaPath(jobId), "utf8")) as DetachedJobMeta;
          if (meta.status === "running") {
            meta.status = "stopped";
            meta.reason = "process exit";
            await writeFile(this.metaPath(jobId), JSON.stringify(meta), { mode: 0o600 });
          }
        } catch {
          // 忽略。
        }
      }),
    );
  }

  /** 读取当前状态与输出；进程重启后通过 PID 存活检查推断是否仍在运行。 */
  async poll(jobId: string): Promise<DetachedJobSnapshot | undefined> {
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return undefined;
    let meta: DetachedJobMeta;
    try {
      meta = JSON.parse(await readFile(this.metaPath(jobId), "utf8")) as DetachedJobMeta;
    } catch {
      return undefined;
    }
    // 本进程跟踪的子进程刚退出时，close 处理器可能还在写 exitCode；
    // 等它写完再读，避免把真实退出码误判成 null。进程重启后没有 settled，直接按 PID 推断。
    // 注意：必须用 settled 而不是 children 判断，因为 close 一进来就先删了 children，
    // 此时 persist 还没写完，用 children 判断会跳过等待、复现 exitCode=null。
    if (meta.status === "running" && !this.isAlive(meta) && this.settled.has(jobId)) {
      await Promise.race([
        this.settled.get(jobId),
        new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
      ]);
      try {
        meta = JSON.parse(await readFile(this.metaPath(jobId), "utf8")) as DetachedJobMeta;
      } catch {
        // 读回失败时沿用原状态。
      }
    }
    if (meta.status === "running") {
      // 检查 PID 是否被 OS 重用（通过 proc starttime），避免把孤儿 job 永远标为 running。
      if (process.platform === "linux" && meta.pid && meta.procStarttime !== undefined) {
        const currentStarttime = readProcStarttime(meta.pid);
        if (currentStarttime === undefined || currentStarttime !== meta.procStarttime) {
          meta.status = "completed";
          meta.exitCode = null;
          return this.snapshot(jobId, meta);
        }
      }
      if (!this.isAlive(meta)) {
        meta.status = "completed";
        meta.exitCode = null;
      }
    }
    return this.snapshot(jobId, meta);
  }

  /** 列出已完成但尚未通知的后台 job；进程重启后也能从磁盘恢复。 */
  async listUnnotified(): Promise<DetachedJobSnapshot[]> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return [];
    }
    const found: DetachedJobSnapshot[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const jobId = name.slice(0, -5);
      try {
        const meta = JSON.parse(await readFile(this.metaPath(jobId), "utf8")) as DetachedJobMeta;
        if (meta.status === "running" || meta.notified) continue;
        found.push(await this.snapshot(jobId, meta));
      } catch {
        // 元数据损坏的条目跳过，不影响其它 job。
      }
    }
    return found;
  }

  /**
   * 标记结果已通知，并删除该 job 的元数据与输出文件。
   *
   * 结果在调用方已读入内存并会写入本轮轨迹，磁盘文件不再需要；不删除会导致
   * `listUnnotified` 每次全量读盘、文件无限堆积。删除失败不影响主流程。
   */
  async markNotified(jobId: string): Promise<void> {
    let meta: DetachedJobMeta;
    try {
      meta = JSON.parse(await readFile(this.metaPath(jobId), "utf8")) as DetachedJobMeta;
    } catch {
      return;
    }
    meta.notified = true;
    try {
      await writeFile(this.metaPath(jobId), JSON.stringify(meta), { mode: 0o600 });
    } catch {
      // 写回失败时仍尝试删除，避免文件残留。
    }
    await this.removeFiles(jobId);
  }

  /** 删除某个 job 的元数据与输出文件（best-effort）。 */
  private async removeFiles(jobId: string): Promise<void> {
    await Promise.all([
      rm(this.metaPath(jobId), { force: true }).catch(() => undefined),
      rm(this.outputPath(jobId), { force: true }).catch(() => undefined),
    ]);
  }

  /** 删除某个会话的全部 job 文件；用于会话删除时回收 exec-jobs。 */
  async removeConversationJobs(conversationId: string): Promise<number> {
    return this.removeMatching((meta) => meta.conversationId === conversationId);
  }

  /** 删除早于 cutoff 的 job 文件（无论是否已通知）；用于保留期清理。 */
  async cleanupOlderThan(cutoffMs: number): Promise<number> {
    return this.removeMatching((meta) => {
      const started = Date.parse(meta.startedAt);
      return Number.isFinite(started) && started < cutoffMs;
    });
  }

  private async removeMatching(predicate: (meta: DetachedJobMeta) => boolean): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const jobId = name.slice(0, -5);
      let meta: DetachedJobMeta;
      try {
        meta = JSON.parse(await readFile(this.metaPath(jobId), "utf8")) as DetachedJobMeta;
      } catch {
        continue;
      }
      if (!predicate(meta)) continue;
      await this.removeFiles(jobId);
      removed += 1;
    }
    return removed;
  }

  /** 停止后台命令；非 Windows 用负 PID 杀掉整个进程组。 */
  async stop(jobId: string): Promise<boolean> {
    const child = this.children.get(jobId);
    let meta: DetachedJobMeta | undefined;
    try {
      meta = JSON.parse(await readFile(this.metaPath(jobId), "utf8")) as DetachedJobMeta;
    } catch {
      return false;
    }
    if (!child && !this.isAlive(meta)) return false;
    // Linux 下验证 PID 未被 OS 重用：对比 /proc/<pid>/stat 的 starttime，避免误杀无关进程组。
    if (process.platform === "linux" && meta.pid && meta.procStarttime !== undefined) {
      const currentStarttime = readProcStarttime(meta.pid);
      if (currentStarttime === undefined || currentStarttime !== meta.procStarttime) {
        meta.status = "stopped";
        meta.reason = "stopped by user (pid reused)";
        this.stopped.add(jobId);
        this.children.delete(jobId);
        this.settled.delete(jobId);
        await writeFile(this.metaPath(jobId), JSON.stringify(meta), { mode: 0o600 });
        return false;
      }
    }
    try {
      if (process.platform !== "win32" && meta.pid) {
        process.kill(-meta.pid, "SIGKILL");
      } else if (meta.pid) {
        // Windows 上 shell 的子进程不会随父进程一起退出，必须杀整棵树。
        spawnBestEffort("taskkill", ["/PID", String(meta.pid), "/T", "/F"]);
      } else if (child) {
        child.kill("SIGKILL");
      }
    } catch {
      // 进程可能已经退出。
    }
    meta.status = "stopped";
    meta.reason = "stopped by user";
    this.stopped.add(jobId);
    await writeFile(this.metaPath(jobId), JSON.stringify(meta), { mode: 0o600 });
    this.children.delete(jobId);
    this.settled.delete(jobId);
    return true;
  }

  private isAlive(meta: DetachedJobMeta): boolean {
    if (!meta.pid) return false;
    try {
      process.kill(meta.pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private async snapshot(jobId: string, meta: DetachedJobMeta): Promise<DetachedJobSnapshot> {
    let stdout = "";
    let fileSize = 0;
    try {
      const content = await readFile(this.outputPath(jobId));
      stdout = content.toString("utf8");
      fileSize = content.length;
    } catch {
      // 输出文件还没落盘时按空输出处理。
    }
    // 以文件大小作为后备：若写入已达上限，即使 meta.truncated 尚未落盘，也应标记截断。
    const truncated = meta.truncated ?? fileSize >= meta.maxOutputBytes;
    return {
      jobId,
      ...(meta.conversationId ? { conversationId: meta.conversationId } : {}),
      command: meta.command,
      status: meta.status,
      exitCode: meta.exitCode,
      stdout,
      truncated,
      durationMs: Math.max(0, Date.now() - Date.parse(meta.startedAt)),
      ...(meta.reason ? { reason: meta.reason } : {}),
    };
  }
}
