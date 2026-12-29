// @ts-nocheck
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeBoundedCommand, type RunCommandToolOptions } from "../../../src/agent/extensions/execution/index.js";

let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

function options(tmpPath: string, tmpMaxBytes?: number): RunCommandToolOptions {
  const run = vi.fn(async () => ({
    command: "echo ok", backend: "local" as const, exitCode: 0, stdout: "ok", stderr: "",
    truncated: false, durationMs: 1, aborted: false,
  }));
  return {
    backend: { kind: "local", run },
    cwd: "/workspace",
    maxTimeoutMs: 10_000,
    maxOutputBytes: 1024,
    tmpPath,
    tmpMaxBytes,
  };
}

describe("session-scoped execution tmp", () => {
  it("passes tmpPath to the backend so the sandbox can mount it", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-exec-tmp-"));
    const tmpPath = join(directory, "session");
    const opts = options(tmpPath);
    await executeBoundedCommand(opts, "c1", { command: "echo ok" });
    expect(opts.backend.run).toHaveBeenCalledWith(
      expect.objectContaining({ tmpPath }),
      expect.anything(),
      expect.any(Function),
    );
  });

  it("clears an oversized tmp directory and warns the model", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-exec-tmp-"));
    const tmpPath = join(directory, "session");
    // 先造一个超限的会话目录
    await mkdir(tmpPath, { recursive: true });
    await writeFile(join(tmpPath, "big.bin"), Buffer.alloc(128));
    const result = await executeBoundedCommand(options(tmpPath, 32), "c1", { command: "echo ok" });
    expect(result.failed).toBe(false);
    expect(result.text).toContain("session temporary directory exceeded the size limit");
    expect(await readdir(tmpPath)).toEqual([]);
  });

  it("keeps tmp files when under the limit", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-exec-tmp-"));
    const tmpPath = join(directory, "session");
    await mkdir(tmpPath, { recursive: true });
    await writeFile(join(tmpPath, "keep.txt"), "data");
    const result = await executeBoundedCommand(options(tmpPath, 1024), "c1", { command: "echo ok" });
    expect(result.text).not.toContain("exceeded the size limit");
    expect(await readdir(tmpPath)).toEqual(["keep.txt"]);
  });
});
