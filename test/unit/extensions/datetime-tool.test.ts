// @ts-nocheck
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createDateTimeExtension } from "../../../src/agent/extensions/datetime/index.js";

describe("current datetime tool", () => {
  it("returns an authoritative UTC date from the injected clock", async () => {
    const fixed = new Date("2026-11-28T03:14:15.000Z");
    let tool: { execute: (id: string, params: Record<string, unknown>) => Promise<{ content: { text: string }[] }> } | undefined;
    createDateTimeExtension({ now: () => fixed })({
      registerTool: (registered) => { tool = registered; },
    } as unknown as ExtensionAPI);
    const result = await tool!.execute("call-1", {});
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      iso: "2026-11-28T03:14:15.000Z",
      date: "2026-11-28",
      time: "03:14:15Z",
      timezone: "UTC",
      weekday: "Saturday",
      epochMs: fixed.getTime(),
    });
  });
});
