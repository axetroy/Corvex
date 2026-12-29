// @ts-nocheck
import { createServer, type Server } from "node:http";
import { execFile as execFileCallback, spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { GitManager, type Workspace } from "../../src/git/manager.js";

const run = promisify(execFileCallback);

/**
 * 本地 Git Smart HTTP 远端，直接调用 git 自带的 upload-pack / receive-pack，
 * 不依赖 git http-backend（Windows 的 Git 发行版通常没有安装该子命令）。
 */
async function startGitHttp(reposRoot: string): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const match = /^\/([^/]+\.git)\/(info\/refs|git-upload-pack|git-receive-pack)$/.exec(url.pathname);
    if (!match) {
      response.statusCode = 404;
      response.end();
      return;
    }
    const repo = join(reposRoot, match[1]);
    const service = match[2] === "info/refs" ? url.searchParams.get("service") : match[2];
    if (service !== "git-upload-pack" && service !== "git-receive-pack") {
      response.statusCode = 400;
      response.end();
      return;
    }
    const advertise = match[2] === "info/refs";
    const child = spawn("git", [
      service.replace(/^git-/, ""), "--stateless-rpc", ...(advertise ? ["--advertise-refs"] : []), repo,
    ], {
      env: {
        ...process.env,
        ...(request.headers["git-protocol"] ? { GIT_PROTOCOL: String(request.headers["git-protocol"]) } : {}),
      },
    });
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    request.on("data", (chunk: Buffer) => child.stdin.write(chunk));
    request.on("end", () => child.stdin.end());
    child.on("close", (code) => {
      if (code !== 0) {
        response.statusCode = 500;
        response.end(Buffer.concat(errors));
        return;
      }
      response.statusCode = 200;
      response.setHeader("Content-Type", `application/x-${service}-${advertise ? "advertisement" : "result"}`);
      response.setHeader("Cache-Control", "no-cache");
      if (advertise) {
        // Smart HTTP 的 refs 广告需要以服务声明 pkt-line 和 flush-pkt 开头。
        const declaration = `# service=${service}\n`;
        response.write(`${(4 + Buffer.byteLength(declaration)).toString(16).padStart(4, "0")}${declaration}0000`);
      }
      response.end(Buffer.concat(chunks));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no TCP address");
  return {
    port: address.port,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function commitAll(path: string, file: string, content: string): Promise<string> {
  await writeFile(join(path, file), content);
  await run("git", ["-C", path, "add", "-A"]);
  await run("git", ["-C", path, "commit", "-q", "-m", `update ${file}`]);
  return (await run("git", ["-C", path, "rev-parse", "HEAD"], { encoding: "utf8" })).stdout.trim();
}

describe("Git push recovery", () => {
  let cleanup: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    for (const fn of cleanup.reverse()) await fn().catch(() => undefined);
    cleanup = [];
  });

  it("recovers a non-fast-forward push via sync + pull + rebase instead of looping", async () => {
    const dir = await mkdtemp(join(tmpdir(), "corvex-push-recovery-"));
    const reposRoot = join(dir, "repos");
    const root = join(dir, "storage");
    await mkdir(reposRoot, { recursive: true });

    const remote = join(reposRoot, "project.git");
    await run("git", ["init", "-q", "--bare", remote]);
    await run("git", ["--git-dir", remote, "config", "http.receivepack", "true"]);
    const { port, close } = await startGitHttp(reposRoot);
    cleanup.push(close);
    const baseUrl = `http://127.0.0.1:${port}`;
    const url = `${baseUrl}/project.git`;

    // 建立远端 master 基线。
    const seed = join(dir, "seed");
    await run("git", ["clone", "-q", url, seed]);
    await run("git", ["-C", seed, "config", "user.email", "test@example.com"]);
    await run("git", ["-C", seed, "config", "user.name", "test"]);
    const baseSha = await commitAll(seed, "a.txt", "base\n");
    await run("git", ["-C", seed, "push", "-q", "origin", "master"]);

    const manager = new GitManager(root, baseUrl);
    await manager.initialize();
    const workspace = await manager.prepareConversationWorkspace(7, "a1111111-1111-4111-8111-111111111111", url, baseSha);
    const bound: Workspace = workspace;
    await run("git", ["-C", bound.path, "config", "user.email", "test@example.com"]);
    await run("git", ["-C", bound.path, "config", "user.name", "test"]);

    // 本轮在 worktree 里写入测试并提交，得到待推送的本地提交。
    await writeFile(join(bound.path, "b.test.ts"), "test\n");
    await run("git", ["-C", bound.path, "add", "-A"]);
    await run("git", ["-C", bound.path, "commit", "-q", "-m", "add tests"]);
    const localSha = (await run("git", ["-C", bound.path, "rev-parse", "HEAD"], { encoding: "utf8" })).stdout.trim();

    // 远端分支在 meanwhile 被推进，制造非快进场景。
    await commitAll(seed, "remote.txt", "remote\n");
    await run("git", ["-C", seed, "push", "-q", "origin", "master"]);
    await run("git", ["-C", seed, "push", "-q", "origin", `master:fix/asar`]);

    // 第一次推送应被拒，并给出明确的恢复指引（而不是含糊的非快进错误）。
    await expect(manager.pushBranchToGitLab(7, localSha, "fix/asar", undefined, "token"))
      .rejects.toThrow(/has advanced|rebase onto origin\/fix\/asar/);

    // sync + pull 后 origin/fix/asar 可用，模型可 rebase 恢复。
    const synced = await manager.syncMirrorFromGitLab(7, undefined, "token");
    expect(synced.branches).toContain("fix/asar");
    await manager.fetchFromMirror(bound, undefined, "token");
    const remoteTip = (await run("git", ["-C", bound.path, "rev-parse", "origin/fix/asar"], { encoding: "utf8" })).stdout.trim();
    expect(remoteTip).toMatch(/^[0-9a-f]{40}$/);

    // rebase 到最新远端分支后再次推送成功，闭环。
    await manager.rebaseWorktree(bound, "origin/fix/asar");
    const rebased = (await run("git", ["-C", bound.path, "rev-parse", "HEAD"], { encoding: "utf8" })).stdout.trim();
    await expect(manager.pushBranchToGitLab(7, rebased, "fix/asar", undefined, "token"))
      .resolves.toMatchObject({ branch: "fix/asar", sha: rebased });
  }, 30_000);

  it("allows a second publish in the same turn once the sync base advances", async () => {
    const dir = await mkdtemp(join(tmpdir(), "corvex-base-advance-"));
    const reposRoot = join(dir, "repos");
    const root = join(dir, "storage");
    await mkdir(reposRoot, { recursive: true });
    const remote = join(reposRoot, "project.git");
    await run("git", ["init", "-q", "--bare", remote]);
    await run("git", ["--git-dir", remote, "config", "http.receivepack", "true"]);
    const { port, close } = await startGitHttp(reposRoot);
    cleanup.push(close);
    const baseUrl = `http://127.0.0.1:${port}`;
    const url = `${baseUrl}/project.git`;

    const seed = join(dir, "seed");
    await run("git", ["clone", "-q", url, seed]);
    await run("git", ["-C", seed, "config", "user.email", "test@example.com"]);
    await run("git", ["-C", seed, "config", "user.name", "test"]);
    const baseSha = await commitAll(seed, "a.txt", "base\n");
    await run("git", ["-C", seed, "push", "-q", "origin", "master"]);

    const manager = new GitManager(root, baseUrl);
    await manager.initialize();
    const conversationId = "c3333333-3333-4333-8333-333333333333";
    const workspace = await manager.prepareConversationWorkspace(7, conversationId, url, baseSha);
    await run("git", ["-C", workspace.path, "config", "user.email", "test@example.com"]);
    await run("git", ["-C", workspace.path, "config", "user.name", "test"]);

    // 第一次「写测试 → commit → publish」。
    await writeFile(join(workspace.path, "first.test.ts"), "first\n");
    const first = await manager.saveConversationChanges(workspace, conversationId, undefined, "add first tests");
    expect(first).toBeDefined();
    await expect(manager.pushBranchToGitLab(7, first!.sha, "master", undefined, "token"))
      .resolves.toMatchObject({ branch: "master", sha: first!.sha });

    // 模拟 Runner 的 publish 成功后推进基线：基线前进 + 清掉会话 ref。
    workspace.headSha = first!.sha;
    await manager.clearConversationChangesRef(7, conversationId);

    // 第二次写入必须以新基线为父提交，否则 push 会与第一次的提交分叉而被拒。
    await writeFile(join(workspace.path, "second.test.ts"), "second\n");
    const second = await manager.saveConversationChanges(workspace, conversationId, undefined, "add second tests");
    expect(second).toBeDefined();
    const parent = (await run("git", ["-C", workspace.path, "rev-parse", `${second!.sha}^`], { encoding: "utf8" })).stdout.trim();
    expect(parent).toBe(first!.sha);
    await expect(manager.pushBranchToGitLab(7, second!.sha, "master", undefined, "token"))
      .resolves.toMatchObject({ branch: "master", sha: second!.sha });

    // 远端最终停在第二个提交，整轮无需 sync/rebase。
    const remoteHead = (await run("git", [`--git-dir=${remote}`, "rev-parse", "refs/heads/master"], { encoding: "utf8" })).stdout.trim();
    expect(remoteHead).toBe(second!.sha);
  }, 30_000);
});
