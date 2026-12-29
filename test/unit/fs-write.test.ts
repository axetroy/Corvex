// @ts-nocheck
import { readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { replaceTextExactly, maxReplaceBytes, maxWriteBytes, resolveWorktreePath } from "../../src/agent/fs/index.js";

describe("worktree path guard", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  it("resolves relative paths and rejects escapes, .git and symlinks", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-fs-write-"));
    await writeFile(join(root, "a.txt"), "a");
    await expect(resolveWorktreePath(root, "src/a.ts")).resolves.toMatchObject({ path: "src/a.ts" });
    await expect(resolveWorktreePath(root, "../escape")).rejects.toThrow("invalid repository-relative path");
    await expect(resolveWorktreePath(root, ".git/config")).rejects.toThrow(".git");
    const resolved = await resolveWorktreePath(root, "a.txt");
    // macOS 的 /var 与 Windows 的短路径都可能是符号链接，统一按 realpath 比较。
    expect(resolved.target).toBe(await realpath(join(root, "a.txt")));
  });

  it("accepts worktree:// URIs as the same protocol used by reads", async () => {
    root = await mkdtemp(join(tmpdir(), "corvex-fs-write-"));
    await writeFile(join(root, "a.txt"), "a");
    await expect(resolveWorktreePath(root, "worktree://a.txt")).resolves.toMatchObject({ path: "a.txt" });
    await expect(resolveWorktreePath(root, "worktree://../escape")).rejects.toThrow("invalid repository-relative path");
    await expect(resolveWorktreePath(root, "/etc/passwd")).rejects.toThrow("absolute host paths");
    await expect(resolveWorktreePath(root, "upload://u-1/a.txt")).rejects.toThrow("unsupported path scheme");
  });
});

describe("exact text replacement", () => {
  it("replaces one exact match", () => {
    expect(replaceTextExactly("const a = 1;\nconst b = 2;", "const a = 1;", "const a = 3;", false)).toEqual({
      updated: "const a = 3;\nconst b = 2;",
      replaced: 1,
    });
  });

  it("replaces all matches when requested", () => {
    expect(replaceTextExactly("a\na\nb", "a", "x", true)).toEqual({ updated: "x\nx\nb", replaced: 2 });
  });

  it("rejects missing or ambiguous matches", () => {
    expect(() => replaceTextExactly("hello", "nope", "x", false)).toThrow("not found");
    expect(() => replaceTextExactly("a a", "a", "x", false)).toThrow("matched 2 times");
  });

  it("caps replacement fragment size with actionable guidance", () => {
    expect(() => replaceTextExactly("x", "", "y", false)).toThrow("use search_text to locate a smaller unique snippet");
    expect(() => replaceTextExactly("x", "x", "y".repeat(maxReplaceBytes + 1), false))
      .toThrow("split the change into smaller edits or use write_file");
  });

  it("edits a small snippet inside content larger than the whole-file write limit", () => {
    // 编辑大文件（如 yarn.lock）里的一行不应被整文件大小挡住；上限只约束替换片段。
    const large = "line\n".repeat(Math.ceil((maxWriteBytes * 2) / 5)) + "unique-marker\n";
    expect(Buffer.byteLength(large)).toBeGreaterThan(maxWriteBytes);
    expect(replaceTextExactly(large, "unique-marker", "changed-marker", false)).toMatchObject({ replaced: 1 });
  });

  it("does not apply the whole-file size check to editFile in the runner", () => {
    const source = readFileSync(
      new URL("../../src/app/conversation-runner.ts", import.meta.url),
      "utf8",
    );
    const start = source.indexOf("const editFile = async");
    const end = source.indexOf("const deleteFile = async", start);
    const body = source.slice(start, end);
    expect(body).not.toContain("maxWriteBytes");
    // write_file 本身写整文件，仍保留该上限。
    const writeStart = source.indexOf("const writeFile = async");
    expect(source.slice(writeStart, start)).toContain("maxWriteBytes");
  });
});
