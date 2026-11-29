import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
  createTitleExtension,
  refineConversationTitle,
  type TitleRefineOptions,
} from "../../../src/agent/extensions/title/index.js";

type ModelRequest = Parameters<TitleRefineOptions["generate"]>[0];

function options(overrides: Partial<TitleRefineOptions> = {}): TitleRefineOptions {
  return {
    firstTurn: true,
    titleRequest: "fix the login bug",
    language: "en",
    workspacePath: "/tmp/worktree",
    signal: new AbortController().signal,
    generate: async () => ({ content: "A concise title" }),
    onTitle: () => {},
    ...overrides,
  };
}

describe("title refine extension", () => {
  it("normalizes the model title and reports it", async () => {
    const titles: string[] = [];
    const seen: ModelRequest[] = [];
    await refineConversationTitle(options({
      generate: async (request) => {
        seen.push(request);
        return { content: '"A concise title"' };
      },
      onTitle: (title) => titles.push(title),
    }));
    expect(titles).toEqual(["A concise title"]);
    expect(seen[0]).toMatchObject({
      taskType: "conversation",
      noTools: true,
      userPrompt: "fix the login bug",
    });
  });

  it("keeps the deterministic title when refinement fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const titles: string[] = [];
    await refineConversationTitle(options({
      generate: async () => { throw new Error("model unavailable"); },
      onTitle: (title) => titles.push(title),
    }));
    expect(titles).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("triggers once at agent_end for the first turn only", async () => {
    const handlers = new Map<string, () => void>();
    const pi = {
      on: (name: string, fn: () => void) => {
        handlers.set(name, fn);
        return () => { handlers.delete(name); };
      },
    } as unknown as ExtensionAPI;
    const titles: string[] = [];
    createTitleExtension(options({ onTitle: (title) => titles.push(title) }))(pi);
    const end = handlers.get("agent_end");
    expect(end).toBeDefined();
    end?.();
    end?.();
    await vi.waitFor(() => expect(titles).toEqual(["A concise title"]));
  });

  it("does not register work on later turns", () => {
    const handlers = new Map<string, () => void>();
    const pi = {
      on: (name: string, fn: () => void) => {
        handlers.set(name, fn);
        return () => { handlers.delete(name); };
      },
    } as unknown as ExtensionAPI;
    const titles: string[] = [];
    createTitleExtension(options({ firstTurn: false, onTitle: (title) => titles.push(title) }))(pi);
    handlers.get("agent_end")?.();
    expect(titles).toEqual([]);
  });
});
