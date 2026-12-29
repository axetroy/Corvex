// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultDependencies } from "../../src/agent/extensions/web-read/index.js";
import { fetchSourceArchive } from "../../src/agent/skill-sources.js";

describe("skill source archives", () => {
  afterEach(() => vi.restoreAllMocks());

  it("resolves remote hosts through the shared DNS dependency", async () => {
    // 返回私网地址让 SSRF 校验在发起网络请求前就中止；关键是断言复用了真实解析器。
    const resolve = vi.spyOn(defaultDependencies, "resolve")
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 as const }]);
    await expect(fetchSourceArchive({ channel: "url", value: "https://example.com/skills.zip" }))
      .rejects.toThrow("does not resolve exclusively to public IP addresses");
    expect(resolve).toHaveBeenCalledWith("example.com");
  });

  it("honors a short timeout override and reports its duration", async () => {
    const dependencies = {
      resolve: vi.fn(async () => [{ address: "93.184.216.34", family: 4 as const }]),
      request: vi.fn((_url: URL, _address: unknown, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })),
    };
    await expect(fetchSourceArchive(
      { channel: "url", value: "https://example.com/skills.zip" },
      { timeoutMs: 30, dependencies },
    )).rejects.toThrow("web request timed out after 30ms");
  });

  it("refuses a GitLab archive redirect that leaves the configured origin", async () => {
    const dependencies = {
      resolve: vi.fn(async () => [{ address: "93.184.216.34", family: 4 as const }]),
      request: vi.fn(async () => ({
        status: 302,
        location: "https://evil.example.com/steal",
        body: Buffer.alloc(0),
      })),
    };
    await expect(fetchSourceArchive(
      { channel: "gitlab", value: "group/project" },
      {
        gitlab: { authToken: "user-token", listProjects: async () => [{ id: 1, path_with_namespace: "group/project" }] } as never,
        gitlabBaseUrl: "https://gitlab.example.com",
        dependencies,
      },
    )).rejects.toThrow("left the configured GitLab origin");
  });
});
