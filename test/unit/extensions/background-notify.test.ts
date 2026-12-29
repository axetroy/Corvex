// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  buildBackgroundNotice,
  createBackgroundNotifyExtension,
  type BackgroundResult,
} from "../../../src/agent/extensions/background-notify/index.js";

const result = (overrides: Partial<BackgroundResult> = {}): BackgroundResult => ({
  jobId: "job-1",
  command: "npm test",
  status: "completed",
  exitCode: 0,
  stdout: "all tests passed",
  truncated: false,
  ...overrides,
});

describe("background completion notice", () => {
  it("returns an empty notice when nothing finished", () => {
    expect(buildBackgroundNotice([], "en")).toBe("");
  });

  it("embeds bounded, redacted results", () => {
    const notice = buildBackgroundNotice([result({ stdout: "x".repeat(5_000) })], "en");
    expect(notice).toContain("<background_results>");
    expect(notice).toContain("job-1");
    expect(notice).toContain("exitCode=0");
    expect(notice).toContain("x".repeat(4_000));
    expect(notice).not.toContain("x".repeat(4_001));
  });

  it("injects the notice into the system prompt on before_agent_start", () => {
    let handler: ((event: Record<string, unknown>) => void) | undefined;
    const pi = {
      on: (name: string, fn: (event: Record<string, unknown>) => void) => {
        if (name === "before_agent_start") handler = fn;
        return () => { handler = undefined; };
      },
    } as unknown as ExtensionAPI;
    createBackgroundNotifyExtension({ results: [result()], language: "en" })(pi);
    const sections: Record<string, string> = {};
    handler?.({ systemPromptOptions: { sections } });
    expect(sections.background_results).toContain("all tests passed");
  });

  it("does not register anything without results", () => {
    const handlers: string[] = [];
    const pi = {
      on: (name: string) => { handlers.push(name); return () => {}; },
    } as unknown as ExtensionAPI;
    createBackgroundNotifyExtension({ results: [], language: "en" })(pi);
    expect(handlers).toEqual([]);
  });
});
