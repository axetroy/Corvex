// @ts-nocheck
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { ExecutionConfig } from "../../src/config/config.js";
import {
  buildContainerArgs, parseContainerMounts, resolveHostPath, SandboxExecutionBackend,
} from "../../src/agent/execution/sandbox.js";

const execFileAsync = promisify(execFile);

const sandboxConfig: ExecutionConfig["sandbox"] = {
  runtime: "docker",
  image: "alpine:3.20",
  socket: "/var/run/docker.sock",
  memory: "2g",
  cpus: 1,
  pidsLimit: 256,
  tmpfsSizeMb: 512,
  logMaxSizeMb: 4,
  logMaxFile: 2,
  network: "bridge",
  readOnlyMounts: [],
  timeoutMs: 30_000,
  maxOutputBytes: 256 << 10,
};

const request = {
  command: "echo hello",
  cwd: "/tmp/worktree",
  timeoutMs: 5_000,
  maxOutputBytes: 4_096,
};

describe("sandbox container args", () => {
  it("builds an isolated container invocation", () => {
    const args = buildContainerArgs(sandboxConfig, request, "corvex-exec-test");
    expect(args).toContain("--network");
    expect(args[args.indexOf("--network") + 1]).toBe("bridge");
    expect(args).toContain("--cap-drop");
    expect(args).toContain("--security-opt");
    expect(args).toContain("--read-only");
    const tmpfs = args[args.indexOf("--tmpfs") + 1];
    expect(tmpfs).toBe("/tmp:rw,size=512m");
    expect(args).toContain("HOME=/tmp");
    expect(args).toContain("npm_config_cache=/corvex-cache/npm");
    // 注入 NODE_ENV=production 会让 npm / yarn 安装时跳过 devDependencies。
    expect(args.some((arg) => arg.startsWith("NODE_ENV="))).toBe(false);
    expect(args).toContain("--pids-limit");
    expect(args).toContain("--rm");
    expect(args).toContain("--name");
    expect(args[args.indexOf("--name") + 1]).toBe("corvex-exec-test");
    expect(args.some((arg) => arg.includes("type=bind") && arg.includes("target=/workspace"))).toBe(true);
    expect(args[args.indexOf("--log-driver") + 1]).toBe("json-file");
    expect(args).toContain("max-size=4m");
    expect(args).toContain("max-file=2");
    expect(args.at(-5)).toBe("/bin/bash");
    expect(args.at(-4)).toBe("-o");
    expect(args.at(-3)).toBe("pipefail");
    expect(args.at(-2)).toBe("-c");
    expect(args.at(-1)).toBe("echo hello");
  });

  it("runs as the same uid/gid as the Corvex process so bind mounts are writable", () => {
    const args = buildContainerArgs(sandboxConfig, request, "c");
    if (typeof process.getuid === "function") {
      const expected = typeof process.getgid === "function"
        ? `${process.getuid()}:${process.getgid()}`
        : String(process.getuid());
      expect(args[args.indexOf("--user") + 1]).toBe(expected);
    } else {
      // Windows: process.getuid 不存在，不注入 --user。
      expect(args).not.toContain("--user");
    }
  });

  it("supports a fully network-isolated mode when configured", () => {
    const args = buildContainerArgs({ ...sandboxConfig, network: "none" }, request, "c");
    expect(args[args.indexOf("--network") + 1]).toBe("none");
  });

  it("mounts a dedicated persistent cache directory at /corvex-cache", () => {
    const cachePath = "/data/exec-cache/7";
    const args = buildContainerArgs(sandboxConfig, { ...request, cachePath }, "c");
    expect(args).toContain(`type=bind,source=${cachePath},target=/corvex-cache`);
    const without = buildContainerArgs(sandboxConfig, request, "c");
    expect(without.some((arg) => arg.includes("target=/corvex-cache"))).toBe(false);
  });

  it("mounts a session-scoped host directory at /tmp instead of tmpfs when configured", () => {
    const tmpPath = "/data/exec-tmp/session-1";
    const args = buildContainerArgs(sandboxConfig, { ...request, tmpPath }, "c");
    expect(args).toContain(`type=bind,source=${tmpPath},target=/tmp`);
    expect(args).not.toContain("--tmpfs");
    const without = buildContainerArgs(sandboxConfig, request, "c");
    expect(without).toContain("--tmpfs");
    expect(without[without.indexOf("--tmpfs") + 1]).toBe("/tmp:rw,size=512m");
  });

  it("mounts the project mirror read-only at its host path so linked worktrees resolve", () => {
    const mirrorPath = "/data/mirrors/7.git";
    const args = buildContainerArgs(sandboxConfig, { ...request, mirrorPath }, "c");
    expect(args).toContain(`type=bind,source=${mirrorPath},target=${mirrorPath},readonly`);
    // 未指定镜像时不应额外挂载，避免暴露无关宿主路径。
    const without = buildContainerArgs(sandboxConfig, request, "c");
    expect(without.some((arg) => arg.includes(`${mirrorPath}`))).toBe(false);
  });
});

describe("sandbox host path mapping", () => {
  const mounts = parseContainerMounts([
    "36 35 98:0 /mnt/host-data /data/corvex rw,noatime - ext4 /dev/sda1 rw",
    "37 35 98:0 / / rw,relatime - ext4 /dev/sda1 rw",
    "38 35 0:45 /var/lib/docker/volumes/myvol/_data /data/corvex/state rw - ext4 /dev/sda1 rw",
  ].join("\n"));

  it("maps a container path to the host bind source", () => {
    expect(resolveHostPath("/data/corvex/exec-tmp/abc", mounts)).toBe("/mnt/host-data/exec-tmp/abc");
  });

  it("prefers the longest matching mount point", () => {
    expect(resolveHostPath("/data/corvex/state/corvex.db", mounts))
      .toBe("/var/lib/docker/volumes/myvol/_data/corvex.db");
  });

  it("leaves unmatched paths unchanged", () => {
    expect(resolveHostPath("/usr/local/bin", mounts)).toBe("/usr/local/bin");
  });

  it("does not match a sibling directory sharing the prefix", () => {
    expect(resolveHostPath("/data/corvex-other/file", mounts)).toBe("/data/corvex-other/file");
  });

  it("decodes octal-escaped paths from mountinfo", () => {
    const escaped = parseContainerMounts("1 2 0:1 /host\\040dir /data\\040dir rw - ext4 /dev/sda1 rw");
    expect(resolveHostPath("/data dir/file.txt", escaped)).toBe("/host dir/file.txt");
  });
});

describe("sandbox execution backend (requires docker)", () => {
  let backend: SandboxExecutionBackend | undefined;
  afterEach(() => { backend = undefined; });

  const integrationImage = process.env.CORVEX_TEST_SANDBOX_IMAGE;
  const canRunIntegration = Boolean(integrationImage) && process.platform !== "win32";

  /** 镜像只有在 ubuntu docker-smoke job 里构建；其它平台/本地没有时跳过，避免偶发失败。 */
  async function imageAvailable(image: string): Promise<boolean> {
    try {
      await execFileAsync("docker", ["image", "inspect", image]);
      return true;
    } catch {
      return false;
    }
  }

  it("runs a command in a container when an image is provided", async (ctx) => {
    // 集成测试需要真实容器镜像；未配置或镜像不存在时显式跳过并记录原因，
    // 避免「静默 return」让 CI 看起来跑过、实际从未执行。
    if (!canRunIntegration) {
      ctx.skip("CORVEX_TEST_SANDBOX_IMAGE not set or running on Windows");
      return;
    }
    if (!(await imageAvailable(integrationImage!))) {
      ctx.skip(`sandbox image ${integrationImage} is not present`);
      return;
    }
    backend = new SandboxExecutionBackend({ ...sandboxConfig, image: integrationImage! });
    // 沙箱后端会把 cwd bind-mount 到 /workspace；CI 上没有固定的 /tmp/worktree，
    // 用一个真实存在的临时目录，否则 docker run 直接以 125 退出。
    const cwd = await mkdtemp(join(tmpdir(), "corvex-sandbox-cwd-"));
    try {
      const result = await backend.run({ ...request, cwd, timeoutMs: 30_000 });
      expect(result.backend).toBe("sandbox");
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe("hello");
      expect(result.aborted).toBe(false);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("fails closed when the container runtime is unavailable", async () => {
    backend = new SandboxExecutionBackend({
      ...sandboxConfig,
      runtime: "corvex-definitely-not-a-runtime",
    });
    const result = await backend.run(request);
    expect(result.exitCode).toBeNull();
    expect(result.stderr).toContain("execution error");
  });
});
