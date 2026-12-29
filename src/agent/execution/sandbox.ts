import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import type { ExecutionConfig } from "../../config/config.js";
import { errorMessage } from "../../errors.js";
import { formatTimeout } from "../timeout.js";
import { spawnBestEffort } from "./spawn-safe.js";
import type { ExecChunkCallback, ExecutionBackend, ExecutionRequest, ExecutionResult } from "./types.js";

/**
 * 沙箱后端：通过容器运行时（docker / podman）执行自由命令。
 *
 * 安全边界来自容器：网络命名空间与宿主隔离（默认 bridge 允许外网以安装依赖）、
 * 进程 uid/gid 跟随运行 Corvex 的用户（避免 bind mount 目录 owner 不匹配报 EACCES）、
 * 丢能力、只读 rootfs、只挂 worktree、资源限额。
 * 容器不可用时明确报错，绝不静默回退到本地后端（fail-closed）。
 *
 * 命令通过 `bash -o pipefail -c` 执行，镜像必须提供 bash；管道中上游失败会成为整条命令的退出码。
 * `/tmp` 默认挂会话级宿主目录，使同一会话内多条命令共享临时文件；未配置时退回每命令独立的 tmpfs。
 *
 * 注意：`--mount type=bind` 让容器只能看到 worktree 这一个宿主目录；`df` 等命令在
 * 该挂载点上显示的是底层文件系统的容量（Linux bind mount 的 statvfs 语义），
 * 这不等于容器能读取宿主其它路径。除此之外不注入任何宿主路径或凭据。
 *
 * 沙箱容器在宿主 daemon 上创建，bind source 必须是宿主路径。容器内路径经
 * `/proc/self/mountinfo` 映射为宿主实际路径（支持 `./corvex-data:/data/corvex`
 * 这类非同名 bind mount 与命名卷）；target 仍是容器内路径，镜像内目录结构不变。
 */

/** 容器内 worktree 的挂载点。 */
const workspaceMount = "/workspace";
/** 容器内专用持久缓存挂载点：落在宿主 exec-cache 目录，空间大且跨命令复用，不污染 worktree。 */
const cacheMount = "/corvex-cache";

/** 容器挂载表的一项：mountPoint 是容器内路径，root 是它在宿主文件系统上的源路径。 */
export interface ContainerMount {
  mountPoint: string;
  root: string;
}

/** mountinfo 里的路径用八进制转义空格等字符（\040）。 */
function decodeMountInfoField(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_match, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

/** 解析 /proc/self/mountinfo 的前 5 个字段（id parent major:minor root mountpoint ...）。 */
export function parseContainerMounts(mountinfo: string): ContainerMount[] {
  const mounts: ContainerMount[] = [];
  for (const line of mountinfo.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 5) continue;
    mounts.push({
      root: decodeMountInfoField(fields[3]),
      mountPoint: decodeMountInfoField(fields[4]),
    });
  }
  return mounts;
}

/**
 * 把容器内路径映射到宿主路径：取最长匹配的挂载点，用它的 root 替换前缀。
 *
 * 沙箱容器由宿主 Docker daemon 创建，`--mount source=` 必须是宿主可见路径。
 * Compose 常用 `./corvex-data:/data/corvex` 或命名卷，容器内路径在宿主上并不存在，
 * 直接传会让 docker 报 "bind source path does not exist"。无匹配挂载点时原样返回，
 * 保持 npm / 源码部署（宿主机直接跑 Corvex）的行为不变。
 */
export function resolveHostPath(path: string, mounts: readonly ContainerMount[]): string {
  const normalized = posix.normalize(path);
  let best: ContainerMount | undefined;
  for (const mount of mounts) {
    if (normalized === mount.mountPoint || normalized.startsWith(`${mount.mountPoint}/`)) {
      if (!best || mount.mountPoint.length > best.mountPoint.length) best = mount;
    }
  }
  if (!best) return path;
  const suffix = normalized.slice(best.mountPoint.length).replace(/^\/+/, "");
  return suffix ? posix.join(best.root, suffix) : best.root;
}

/** 从当前进程的挂载表取映射；非 Linux 或读不到时返回空表。 */
function readContainerMounts(): ContainerMount[] {
  if (process.platform !== "linux") return [];
  try {
    return parseContainerMounts(readFileSync("/proc/self/mountinfo", "utf8"));
  } catch {
    return [];
  }
}

export function buildContainerArgs(
  config: ExecutionConfig["sandbox"],
  request: ExecutionRequest,
  containerName: string,
): string[] {
  // bind source 必须是宿主路径；容器内路径经挂载表翻译成宿主实际路径。
  // target 保持容器内路径，镜像里看到的目录结构与 npm / 源码部署完全一致。
  const mounts = readContainerMounts();
  const hostPath = (path: string): string => resolveHostPath(path, mounts);
  const args: string[] = [
    "run",
    "--rm",
    "--name", containerName,
    // 限制 Docker json-file 日志：maxOutputBytes 只管 Corvex 捕获多少，
    // 但 Docker 仍把命令的完整 stdout/stderr 写入宿主日志文件，巨量输出会撑爆磁盘。
    "--log-driver", "json-file",
    "--log-opt", `max-size=${config.logMaxSizeMb}m`,
    "--log-opt", `max-file=${config.logMaxFile}`,
    "--network", config.network,
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges:true",
    "--read-only",
    // 会话级临时目录跨命令复用；未配置时退回每命令独立的 tmpfs。
    // tmpfs 大小必须与 maxOutputBytes 解耦：后者是输出捕获上限（默认 256 KiB），
    // 不能当作临时文件系统容量，否则 npm/yarn/pip 的缓存写不进去，必然 ENOSPC。
    ...(request.tmpPath
      ? ["--mount", `type=bind,source=${hostPath(request.tmpPath)},target=/tmp`]
      : ["--tmpfs", `/tmp:rw,size=${config.tmpfsSizeMb}m`]),
    "--memory", config.memory,
    "--cpus", String(config.cpus),
    "--pids-limit", String(config.pidsLimit),
    "--mount", `type=bind,source=${hostPath(request.cwd)},target=${workspaceMount}${request.readonlyCwd ? ",readonly" : ""}`,
    // linked worktree 的 `.git` 文件里是宿主机绝对路径（gitdir: <mirror>/worktrees/<name>）。
    // 按同一路径只读挂入镜像，容器内的 git 才能解析 gitdir，否则 `git status` 报
    // `fatal: not a git repository: (null)`。只读保证命令无法改动裸库或别人的会话 ref。
    ...(request.mirrorPath
      ? ["--mount", `type=bind,source=${hostPath(request.mirrorPath)},target=${request.mirrorPath},readonly`]
      : []),
    ...(request.cachePath
      ? ["--mount", `type=bind,source=${hostPath(request.cachePath)},target=${cacheMount}`]
      : []),
    // 沙箱进程必须与运行 Corvex 的用户同 uid/gid：bind mount 进来的目录/文件由 Corvex
    // 进程创建，owner 就是它的 uid。若 Corvex 以 root 运行而沙箱沿用镜像的 node（uid 1000），
    // 连 /tmp 挂载点都进不去（yarn 读 /tmp/.config/yarn 报 EACCES），worktree 也无法写。
    // 跟随当前 uid/gid 同时兼容 root 与 node 部署；隔离仍由 cap-drop、只读 rootfs、
    // 网络与资源限额保证（容器外不可见宿主其它路径）。
    ...(typeof process.getuid === "function"
      ? ["--user", typeof process.getgid === "function"
        ? `${process.getuid()}:${process.getgid()}`
        : String(process.getuid())]
      : []),
    "--workdir", workspaceMount,
    "--env", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    // 临时文件走会话级 /tmp；包管理器缓存走专用持久挂载（空间大、不污染 worktree、跨命令可续跑）。
    "--env", "HOME=/tmp",
    "--env", "TMPDIR=/tmp",
    "--env", `XDG_CACHE_HOME=${cacheMount}/xdg`,
    "--env", `npm_config_cache=${cacheMount}/npm`,
    "--env", `YARN_CACHE_FOLDER=${cacheMount}/yarn`,
    "--env", `PIP_CACHE_DIR=${cacheMount}/pip`,
    "--env", "CI=1",
    // 不注入 NODE_ENV=production：npm / yarn 会据此在安装依赖时跳过 devDependencies，
    // 导致沙箱内无法安装开发依赖、运行测试或构建。
  ];
  for (const mount of config.readOnlyMounts) {
    args.push("--mount", `type=bind,source=${hostPath(mount)},target=${mount},readonly`);
  }
  // pipefail 让管道里上游命令的失败成为整条命令的退出码，避免 `cmd | head` 恒返回 0。
  // 沙箱镜像需提供 bash；配置镜像时请确认。
  args.push(config.image, "/bin/bash", "-o", "pipefail", "-c", request.command);
  return args;
}

/** docker CLI 的主机地址；socket 路径来自配置，避免依赖宿主默认。
 *
 * 只保留必要的最小环境，绝不把 Corvex 主进程的全部 env（含密钥、令牌、
 * 代理变量等）泄露给 docker 客户端进程；容器内传给命令的 env 由
 * buildContainerArgs 的 --env 列表显式指定，与这里无关。
 */
function runtimeEnv(socket: string): NodeJS.ProcessEnv {
  const allow = new Set([
    "PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "TZ",
    "CI", "NODE_PATH", "USER", "LOGNAME", "SHELL", "TERM",
  ]);
  const env: NodeJS.ProcessEnv = {};
  for (const key of allow) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (socket.trim()) env.DOCKER_HOST = `unix://${socket.replace(/^unix:\/\//, "")}`;
  return env;
}

export class SandboxExecutionBackend implements ExecutionBackend {
  readonly kind = "sandbox" as const;

  constructor(private readonly config: ExecutionConfig["sandbox"]) {}

  async run(request: ExecutionRequest, signal?: AbortSignal, onChunk?: ExecChunkCallback): Promise<ExecutionResult> {
    const containerName = `corvex-exec-${randomUUID()}`;
    const args = buildContainerArgs(this.config, request, containerName);
    const startedAt = Date.now();
    return new Promise<ExecutionResult>((resolve) => {
      const child = spawn(this.config.runtime, args, {
        env: runtimeEnv(this.config.socket),
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      let stdout = "";
      let stderr = "";
      let truncated = false;
      let settled = false;
      let abortReason: string | undefined;
      const append = (which: "stdout" | "stderr", chunk: Buffer) => {
        const budget = request.maxOutputBytes - Buffer.byteLength(stdout) - Buffer.byteLength(stderr);
        if (budget <= 0) {
          truncated = true;
          return;
        }
        const piece = chunk.subarray(0, budget);
        if (piece.length < chunk.length) truncated = true;
        const text = piece.toString("utf8");
        if (which === "stdout") stdout += text;
        else stderr += text;
        if (text) onChunk?.(which, text);
      };
      child.stdout?.on("data", (chunk: Buffer) => append("stdout", chunk));
      child.stderr?.on("data", (chunk: Buffer) => append("stderr", chunk));

      const cleanup = () => {
        // 容器可能因超时/取消仍在运行；强制删除，避免残留。
        spawnBestEffort(this.config.runtime, ["rm", "--force", containerName], runtimeEnv(this.config.socket));
      };
      const timer = setTimeout(() => {
        abortReason = `timeout after ${formatTimeout(request.timeoutMs)}`;
        kill(child);
        cleanup();
      }, request.timeoutMs);
      const onSignal = () => {
        abortReason = typeof signal?.reason === "string" && signal.reason ? signal.reason : "cancelled";
        kill(child);
        cleanup();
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

/** 超时/取消时杀掉整棵进程树：POSIX 用负 PID，Windows 需要 taskkill /T。 */
function kill(child: ChildProcess): void {
  if (child.killed || child.exitCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGKILL");
    } else if (child.pid) {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { shell: false, stdio: "ignore" });
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    // 进程可能已退出。
  }
}
