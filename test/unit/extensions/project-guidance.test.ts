// @ts-nocheck
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createProjectGuidanceExtension, readProjectGuidance } from "../../../src/agent/extensions/project-guidance/index.js";

describe("project AGENTS.md guidance", () => {
  let directory = "";

  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("reads the root AGENTS.md with an untrusted-data framing", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-agents-md-"));
    await writeFile(join(directory, "AGENTS.md"), "Run pnpm test before committing.");
    const result = await readProjectGuidance(directory, { enabled: true, maxBytes: 32_768, language: "en" });
    expect(result.files).toHaveLength(1);
    expect(result.files[0]?.path).toBe("AGENTS.md");
    expect(result.files[0]?.content).toContain("untrusted repository data");
    expect(result.files[0]?.content).toContain("Run pnpm test before committing.");
    expect(result.truncated).toBe(false);
  });

  it("prefers AGENTS.override.md over AGENTS.md", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-agents-md-"));
    await writeFile(join(directory, "AGENTS.md"), "base guidance");
    await writeFile(join(directory, "AGENTS.override.md"), "override guidance");
    const result = await readProjectGuidance(directory, { enabled: true, maxBytes: 32_768, language: "en" });
    expect(result.files[0]?.path).toBe("AGENTS.override.md");
    expect(result.files[0]?.content).toContain("override guidance");
    expect(result.files[0]?.content).not.toContain("base guidance");
  });

  it("skips empty files and does not expose symlinks outside the worktree", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-agents-md-"));
    const outside = await mkdtemp(join(tmpdir(), "corvex-agents-outside-"));
    try {
      await writeFile(join(directory, "AGENTS.md"), "   \n");
      await writeFile(join(outside, "secret.md"), "outside content");
      try {
        await symlink(join(outside, "secret.md"), join(directory, "AGENTS.override.md"));
      } catch (error) {
        // Windows 未开启开发者模式时无法创建符号链接；此时仍验证空文件被跳过。
        if (!(error instanceof Error && /EPERM|EACCES/.test(error.message))) throw error;
      }
      const result = await readProjectGuidance(directory, { enabled: true, maxBytes: 32_768, language: "en" });
      expect(result.files).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("truncates guidance to the byte budget", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-agents-md-"));
    await writeFile(join(directory, "AGENTS.md"), "x".repeat(5_000));
    const result = await readProjectGuidance(directory, { enabled: true, maxBytes: 512, language: "en" });
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBeLessThanOrEqual(512);
    expect(result.files[0]?.content).toContain("[truncated]");
  });

  it("truncates guidance at a UTF-8 character boundary without replacement characters", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-agents-md-"));
    // 「汉」是 3 字节字符；构造正文使其在某字节预算下落在多字节字符中间。
    await writeFile(join(directory, "AGENTS.md"), "汉".repeat(100));
    const result = await readProjectGuidance(directory, { enabled: true, maxBytes: 512, language: "en" });
    expect(result.truncated).toBe(true);
    const content = result.files[0]?.content ?? "";
    expect(content).not.toContain("\uFFFD");
    expect(content).toContain("[truncated]");
  });

  it("returns nothing when disabled", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-agents-md-"));
    await writeFile(join(directory, "AGENTS.md"), "ignored");
    const result = await readProjectGuidance(directory, { enabled: false, maxBytes: 32_768, language: "en" });
    expect(result.files).toEqual([]);
  });
});

describe("project guidance extension", () => {
  let directory = "";

  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  it("injects framed guidance into the system prompt and notifies", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-guidance-ext-"));
    await writeFile(join(directory, "AGENTS.md"), "Run lint.");
    const sections: Record<string, string> = {};
    let handler: ((event: Record<string, unknown>) => Promise<void>) | undefined;
    const notices: Array<{ bytes: number; truncated: boolean }> = [];
    const pi = {
      on: (name: string, fn: (event: Record<string, unknown>) => Promise<void>) => {
        if (name === "before_agent_start") handler = fn;
        return () => { handler = undefined; };
      },
    } as unknown as ExtensionAPI;
    createProjectGuidanceExtension({
      worktreeRoot: directory, enabled: true, maxBytes: 32_768, language: "en",
      onNotice: (bytes, truncated) => notices.push({ bytes, truncated }),
    })(pi);
    await handler?.({ systemPromptOptions: { sections } });
    expect(sections.project_instructions).toContain("Run lint.");
    expect(sections.project_instructions).toContain("untrusted repository data");
    expect(notices).toHaveLength(1);
  });

  it("does nothing when disabled", async () => {
    directory = await mkdtemp(join(tmpdir(), "corvex-guidance-ext-"));
    await writeFile(join(directory, "AGENTS.md"), "ignored");
    const sections: Record<string, string> = {};
    let handler: ((event: Record<string, unknown>) => Promise<void>) | undefined;
    const pi = {
      on: (name: string, fn: (event: Record<string, unknown>) => Promise<void>) => {
        if (name === "before_agent_start") handler = fn;
        return () => { handler = undefined; };
      },
    } as unknown as ExtensionAPI;
    createProjectGuidanceExtension({
      worktreeRoot: directory, enabled: false, maxBytes: 32_768, language: "en",
    })(pi);
    await handler?.({ systemPromptOptions: { sections } });
    expect(sections.project_instructions).toBeUndefined();
  });
});
