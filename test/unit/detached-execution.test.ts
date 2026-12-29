// @ts-nocheck
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DetachedJobStore } from "../../src/agent/execution/detached.js";

let root: string | undefined;

afterEach(async () => {
  if (root) {
    // Windows 上被杀进程可能短暂持有输出文件句柄，重试几次再清理临时目录。
    for (let i = 0; i < 5; i += 1) {
      try {
        await rm(root, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
  root = undefined;
});

/**
 * 轮询直到 job 结束或超时。CI 上三平台并行、资源紧张时 `node` 启动可能明显变慢，
 * 固定次数的小预算会偶发把仍在 running 的任务误判为失败，这里改用墙钟截止时间。
 */
async function waitForJob(
  store: DetachedJobStore,
  jobId: string,
  timeoutMs = 60_000,
): Promise<Awaited<ReturnType<DetachedJobStore["poll"]>>> {
  const deadline = Date.now() + timeoutMs;
  let current = await store.poll(jobId);
  while (current?.status === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    current = (await store.poll(jobId)) ?? current;
  }
  return current;
}

describe("detached execution", () => {
  it("starts a command in the background and collects bounded output", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    const job = await store.start(`node -e "process.stdout.write('done')"`, root, 4_096);
    expect(job.status).toBe("running");
    expect(job.jobId).toMatch(/^[0-9a-f-]{36}$/i);
    const current = await waitForJob(store, job.jobId);
    expect(current?.status).toBe("completed");
    expect(current?.exitCode).toBe(0);
    expect(current?.stdout).toContain("done");
    expect(current?.truncated).toBe(false);
  });

  it("stops a running job", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    const job = await store.start(`node -e "setTimeout(() => {}, 30000)"`, root, 1_024);
    // 给子进程一点启动时间，确保 stop 命中真实 pid（Windows 上尤其需要）。
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await store.stop(job.jobId)).toBe(true);
    const current = await store.poll(job.jobId);
    expect(current?.status).toBe("stopped");
    expect(current?.reason).toContain("stopped by user");
  });

  it("rejects unknown job ids and bounds output", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    expect(await store.poll("nope")).toBeUndefined();
    expect(await store.stop("nope")).toBe(false);
    const job = await store.start(`node -e "process.stdout.write('abcdefghij')"`, root, 4);
    const current = await waitForJob(store, job.jobId);
    expect(current?.stdout.length).toBeLessThanOrEqual(4);
    expect(current?.truncated).toBe(true);
  });

  it("lists finished jobs once until they are marked notified", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    const job = await store.start(`node -e "process.stdout.write('done')"`, root, 1_024);
    const current = await waitForJob(store, job.jobId);
    expect(current?.status).toBe("completed");
    const first = await store.listUnnotified();
    expect(first.some((item) => item.jobId === job.jobId)).toBe(true);
    await store.markNotified(job.jobId);
    const second = await store.listUnnotified();
    expect(second.some((item) => item.jobId === job.jobId)).toBe(false);
  });

  it("deletes job files after markNotified so they do not accumulate", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    const job = await store.start(`node -e "process.stdout.write('done')"`, root, 1_024, "conv-1");
    expect(job.conversationId).toBe("conv-1");
    await waitForJob(store, job.jobId);
    await store.markNotified(job.jobId);
    expect(await store.poll(job.jobId)).toBeUndefined();
  });

  it("removes only the given conversation's jobs", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    const a = await store.start(`node -e "process.stdout.write('a')"`, root, 1_024, "conv-a");
    const b = await store.start(`node -e "process.stdout.write('b')"`, root, 1_024, "conv-b");
    await waitForJob(store, a.jobId);
    await waitForJob(store, b.jobId);
    expect(await store.removeConversationJobs("conv-a")).toBe(1);
    expect(await store.poll(a.jobId)).toBeUndefined();
    expect(await store.poll(b.jobId)).toBeDefined();
  });

  it("does not inherit NODE_ENV from the Corvex process", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const job = await store.start(
        `node -e "process.stdout.write(process.env.NODE_ENV ?? '<unset>')"`,
        root,
        1_024,
      );
      const current = await waitForJob(store, job.jobId);
      expect(current?.status).toBe("completed");
      expect(current?.stdout).toBe("<unset>");
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  });

  it("cleans up jobs older than the cutoff", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-detached-"));
    const store = new DetachedJobStore(join(root, "jobs"));
    await mkdir(join(root, "jobs"), { recursive: true });
    const oldId = randomUUID();
    await writeFile(join(root, "jobs", `${oldId}.json`), JSON.stringify({
      jobId: oldId, command: "old", cwd: root, pid: undefined,
      startedAt: "2000-01-01T00:00:00.000Z", maxOutputBytes: 1_024,
      status: "completed", exitCode: 0,
    }));
    await writeFile(join(root, "jobs", `${oldId}.out`), "old");
    expect(await store.cleanupOlderThan(Date.now())).toBe(1);
    expect(await store.poll(oldId)).toBeUndefined();
  });
});