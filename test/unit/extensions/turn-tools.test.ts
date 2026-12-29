// @ts-nocheck
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { createTurnToolsExtension, type TurnToolAdapter } from "../../../src/agent/extensions/turn-tools/index.js";

type Execute = (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>;

function listTool(budget: { softQueries?: number; maxQueries?: number } = {}): Execute {
  const tools = new Map<string, unknown>();
  const adapter: TurnToolAdapter = {
    listTurns: () => [{ index: 1, request: "hello" }],
    getTurn: () => undefined,
  };
  const pi = { registerTool: (tool: { name: string; execute: unknown }) => tools.set(tool.name, tool.execute) } as unknown as ExtensionAPI;
  createTurnToolsExtension(adapter, budget)(pi);
  return tools.get("list_turns") as Execute;
}

async function read(execute: Execute) {
  return JSON.parse((await execute("call", {})).content[0]!.text) as Record<string, unknown>;
}

describe("turn history query budget", () => {
  it("warns softly at the soft threshold and still returns the result", async () => {
    const execute = listTool({ softQueries: 1, maxQueries: 5 });
    await read(execute);
    const second = await read(execute);
    expect(second.notice).toContain("nearly exhausted");
    expect(second.result).toBeDefined();
  });

  it("refuses queries past the hard limit", async () => {
    const execute = listTool({ softQueries: 1, maxQueries: 2 });
    await read(execute);
    await read(execute);
    const third = await read(execute);
    expect(third.error).toContain("budget exhausted");
  });

  it("does not throttle with default budgets for a few reads", async () => {
    const execute = listTool();
    for (let i = 0; i < 3; i += 1) {
      expect((await read(execute)).error).toBeUndefined();
    }
  });
});
