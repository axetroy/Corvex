// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { backendScore, createWebSearchExtension, searchWeb } from "../../../src/agent/extensions/web-search/index.js";
import { SearchHealth } from "../../../src/agent/extensions/web-search/health.js";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function recorder(payload: unknown, status = 200) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const request = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return jsonResponse(payload, status);
  });
  return { calls, request, dependencies: { request } };
}

describe("keyless web search", () => {
  it("calls Tavily with the keyless header and no API key", async () => {
    const recorderMock = recorder({
      results: [{ title: "Node 26", url: "https://docs.example.org/node", content: "Release notes" }],
    });
    const result = await searchWeb("  node 26 release  ", 3, {
      blockedHosts: [],
      dependencies: recorderMock.dependencies,
    });

    expect(recorderMock.calls).toHaveLength(1);
    expect(recorderMock.calls[0]?.url).toBe("https://api.tavily.com/search");
    const headers = recorderMock.calls[0]?.init.headers as Record<string, string>;
    expect(headers["X-Tavily-Access-Mode"]).toBe("keyless");
    expect(headers.Authorization).toBeUndefined();
    expect(JSON.parse(String(recorderMock.calls[0]?.init.body))).toMatchObject({
      query: "node 26 release",
      max_results: 3,
      search_depth: "basic",
      include_answer: false,
      include_raw_content: false,
    });
    expect(result.results).toEqual([
      { title: "Node 26", url: "https://docs.example.org/node", snippet: "Release notes" },
    ]);
  });

  it("drops unsafe links and caps third-party snippets", async () => {
    const recorderMock = recorder({
      results: [
        { title: "private", url: "https://10.0.0.1/admin", content: "private" },
        { title: "blocked", url: "https://api.corp.dev/x", content: "blocked" },
        { title: "plain http", url: "http://docs.example.org/x", content: "http" },
        { title: "portal", url: "https://docs.example.org/portal", content: "portal" },
        { title: "long", url: "https://docs.example.org/long", content: "x".repeat(2_000) },
      ],
    });
    const result = await searchWeb("query", 10, {
      blockedHosts: ["corp.dev"],
      dependencies: recorderMock.dependencies,
    });

    expect(result.results.map((item) => item.url)).toEqual([
      "https://docs.example.org/portal",
      "https://docs.example.org/long",
    ]);
    expect(result.results[1]?.snippet).toHaveLength(800);
  });

  it("turns a keyless rate limit into a notice instead of failing the turn", async () => {
    const recorderMock = recorder({ error: "rate limited" }, 429);
    const result = await searchWeb("query", 5, { dependencies: recorderMock.dependencies });
    expect(result).toEqual({
      results: [], backend: "none", notice: expect.stringContaining("rate-limited"),
    });
  });

  it("reports rate limits and other backend failures in the same notice", async () => {
    const request = vi.fn(async (url: string) => url.startsWith("https://api.tavily.com/")
      ? jsonResponse({ error: "rate limited" }, 429)
      : jsonResponse({ error: "bad request" }, 400));
    const result = await searchWeb("query", 5, {
      backends: ["tavily", "exa", "wikipedia"],
      dependencies: { request },
    });
    expect(result.backend).toBe("none");
    expect(result.notice).toContain("rate-limited");
    expect(result.notice).toContain("exa: HTTP 400");
    expect(result.notice).toContain("wikipedia: HTTP 400");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("reports backend failures as a notice instead of throwing", async () => {
    const recorderMock = recorder({ error: "bad request" }, 400);
    const result = await searchWeb("query", 5, {
      backends: ["tavily"],
      dependencies: recorderMock.dependencies,
    });
    expect(result.results).toEqual([]);
    expect(result.notice).toContain("HTTP 400");
  });

  it("tries another keyless backend when the first one is rate-limited", async () => {
    const calls: string[] = [];
    const request = vi.fn(async (url: string) => {
      calls.push(url);
      if (url.startsWith("https://api.tavily.com/")) {
        return new Response(JSON.stringify({ error: "rate limited" }), { status: 429 });
      }
      return jsonResponse({
        query: { search: [{ title: "Wiki", snippet: "An article", _: 1 }] },
      });
    });
    const result = await searchWeb("query", 5, {
      backends: ["tavily", "wikipedia"],
      dependencies: { request },
    });
    expect(result.backend).toBe("wikipedia");
    expect(result.results[0]?.url).toContain("en.wikipedia.org/wiki/Wiki");
    expect(calls.some((url) => url.includes("api.tavily.com"))).toBe(true);
    expect(calls.some((url) => url.includes("wikipedia.org/w/api.php"))).toBe(true);
  });

  it("prefers healthy backends and cools down rate-limited ones", () => {
    const healthy = { successes: 5, failures: 0, latencyMs: 100, cooldownUntil: 0 };
    const cooled = { successes: 5, failures: 0, latencyMs: 100, cooldownUntil: Date.now() + 60_000 };
    expect(backendScore("tavily", healthy)).toBeGreaterThan(backendScore("duckduckgo", healthy));
    expect(backendScore("tavily", cooled)).toBe(-1);
  });

  it("uses an optional Tavily API key instead of keyless mode", async () => {
    const recorderMock = recorder({ results: [{ title: "Node", url: "https://docs.example.org/node", content: "OK" }] });
    await searchWeb("node", 3, {
      backends: ["tavily"],
      tavilyApiKey: "tvly-test",
      dependencies: recorderMock.dependencies,
    });
    const headers = recorderMock.calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tvly-test");
    expect(headers["X-Tavily-Access-Mode"]).toBeUndefined();
  });

  it("exposes a shared health snapshot for the admin page", async () => {
    const health = new SearchHealth();
    const recorderMock = recorder({ results: [{ title: "Node", url: "https://docs.example.org/node", content: "OK" }] });
    await searchWeb("node", 3, {
      backends: ["tavily"],
      health,
      dependencies: recorderMock.dependencies,
    });
    const snapshot = health.snapshot(["tavily"]);
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({ id: "tavily", successes: 1, failures: 0 });
    expect(snapshot[0]!.score).toBeGreaterThan(0);
  });

  it("uses the Exa keyed API when a key is configured", async () => {
    const recorderMock = recorder({
      results: [{ title: "Exa", url: "https://docs.example.org/exa", text: "Keyed result" }],
    });
    const result = await searchWeb("exa", 3, {
      backends: ["exa"],
      apiKeys: { exa: "exa-test" },
      dependencies: recorderMock.dependencies,
    });
    expect(recorderMock.calls[0]?.url).toBe("https://api.exa.ai/search");
    const headers = recorderMock.calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer exa-test");
    expect(result.backend).toBe("exa");
  });

  it("uses the You.com keyed API with X-API-Key when configured", async () => {
    const recorderMock = recorder({
      results: { web: [{ title: "You", url: "https://docs.example.org/you", description: "Keyed result" }] },
    });
    const result = await searchWeb("you", 3, {
      backends: ["you"],
      apiKeys: { you: "ydc-test" },
      dependencies: recorderMock.dependencies,
    });
    expect(recorderMock.calls[0]?.url).toBe("https://ydc-index.io/v1/search");
    const headers = recorderMock.calls[0]?.init.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBe("ydc-test");
    expect(result.backend).toBe("you");
  });

  it("uses TinyFish TinySearch with X-API-Key when configured", async () => {
    const recorderMock = recorder({
      results: [{
        position: 1, site_name: "docs.example.org", title: "Tiny result",
        snippet: "Ranked snippet", url: "https://docs.example.org/tiny",
      }],
    });
    const health = new SearchHealth();
    const result = await searchWeb("tiny fish", 3, {
      backends: ["tinyfish"],
      apiKeys: { tinyfish: "tf-test" },
      health,
      dependencies: recorderMock.dependencies,
    });
    const url = new URL(recorderMock.calls[0]?.url ?? "");
    expect(url.origin + url.pathname).toBe("https://api.search.tinyfish.ai/");
    expect(url.searchParams.get("query")).toBe("tiny fish");
    const headers = recorderMock.calls[0]?.init.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBe("tf-test");
    expect(result.backend).toBe("tinyfish");
    expect(result.results).toEqual([
      { title: "Tiny result", url: "https://docs.example.org/tiny", snippet: "Ranked snippet" },
    ]);
    expect(health.snapshot(["tinyfish"])[0]).toMatchObject({ id: "tinyfish", successes: 1, failures: 0 });
  });

  it("skips TinyFish without an API key instead of calling the network", async () => {
    const recorderMock = recorder({ results: [] });
    const result = await searchWeb("tiny fish", 3, {
      backends: ["tinyfish"],
      dependencies: recorderMock.dependencies,
    });
    expect(recorderMock.request).not.toHaveBeenCalled();
    expect(result.backend).toBe("none");
  });

  it("gives TinyFish a usable health baseline", () => {
    const healthy = { successes: 5, failures: 0, latencyMs: 100, cooldownUntil: 0 };
    expect(backendScore("tinyfish", healthy)).toBeGreaterThan(backendScore("wikipedia", healthy));
  });

  it("validates the query length before calling the network", async () => {
    const recorderMock = recorder({ results: [] });
    await expect(searchWeb("", 5, { dependencies: recorderMock.dependencies })).rejects.toThrow("between 1 and 500");
    await expect(searchWeb("x".repeat(501), 5, { dependencies: recorderMock.dependencies })).rejects.toThrow("between 1 and 500");
    expect(recorderMock.request).not.toHaveBeenCalled();
  });

  it("enforces the per-session query cap and reports tool failures as text", async () => {
    let execute:
      | ((toolCallId: string, params: { query: string; count?: number }) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>)
      | undefined;
    createWebSearchExtension(2, [])({
      registerTool: (tool) => { execute = tool.execute; },
    } as unknown as ExtensionAPI);
    if (!execute) throw new Error("web_search tool was not registered");

    const failed = await execute("call-1", { query: "" });
    expect(JSON.parse(failed.content[0]?.text ?? "{}").notice).toContain("Web search failed");
    expect(failed.isError).toBe(true);
    await execute("call-2", { query: "" });
    const limited = await execute("call-3", { query: "still searching" });
    expect(JSON.parse(limited.content[0]?.text ?? "{}").notice).toContain("session limit of 2 queries reached");
    expect(limited.isError).toBe(true);
  });
});
