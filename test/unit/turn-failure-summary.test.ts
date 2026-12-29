// @ts-nocheck
import { describe, expect, it } from "vitest";
import { buildFailureSummary, type ToolEvidenceEntry } from "../../src/agent/tool-evidence";

function tool(name: string, input: string, status = "succeeded"): ToolEvidenceEntry {
  return { turnId: "turn-1", name, status, input, output: null, error: null };
}

describe("failed turn progress summary", () => {
  it("reports the work done, the last steps and the reason in Chinese", () => {
    const tools = [
      tool("read_file", '{"path":"src/a.ts"}'),
      tool("run_command", '{"command":"npm test"}'),
      tool("grep", '{"pattern":"TODO"}', "failed"),
    ];
    const text = buildFailureSummary("Pi returned an empty completion", tools, "zh-CN");
    expect(text).toContain("本轮未完成");
    expect(text).toContain("3 次工具调用");
    expect(text).toContain("成功 2，失败 1");
    expect(text).toContain("read_file");
    expect(text).toContain("grep");
    expect(text).toContain("get_turn");
  });

  it("uses English copy and no tools is still readable", () => {
    const text = buildFailureSummary("connection error", [], "en");
    expect(text).toContain("This turn did not finish");
    expect(text).toContain("0 tool calls made");
    expect(text).toContain("use get_turn");
  });

  it("redacts host paths from tool arguments", () => {
    const text = buildFailureSummary("boom", [tool("read_file", '{"path":"/Users/me/secret/a.ts"}')], "en");
    expect(text).not.toContain("/Users/me/secret");
  });

  it("bounds very long output", () => {
    const text = buildFailureSummary("x".repeat(5000), [tool("run_command", "y".repeat(5000))], "en", 300);
    expect(text.length).toBeLessThanOrEqual(301);
    expect(text.endsWith("…")).toBe(true);
  });
});
