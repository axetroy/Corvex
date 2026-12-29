// @ts-nocheck
import { describe, expect, it } from "vitest";
import { classifySkillSource, installSkillFromSource } from "../../src/agent/skill-install.js";
import type { SkillStore } from "../../src/agent/skill-store.js";

/**
 * 安装意图与技能名由模型判断，不在服务端做关键字提取；
 * 这里只验证「来源字符串 → 下载通道」的结构化归类。
 */
describe("skill source classification", () => {
  it("classifies GitHub URLs and owner/repo", () => {
    expect(classifySkillSource("https://github.com/vercel-labs/skills")).toEqual({
      channel: "github", value: "vercel-labs/skills",
    });
    expect(classifySkillSource("vercel-labs/skills")).toEqual({
      channel: "github", value: "vercel-labs/skills",
    });
  });

  it("classifies configured GitLab origin as gitlab", () => {
    expect(classifySkillSource("https://gitlab.example.com/group/repo", "https://gitlab.example.com/"))
      .toEqual({ channel: "gitlab", value: "https://gitlab.example.com/group/repo" });
  });

  it("falls back to a generic ZIP URL", () => {
    expect(classifySkillSource("http://example.com/skills.zip"))
      .toEqual({ channel: "url", value: "http://example.com/skills.zip" });
  });
});

describe("model-side skill install", () => {
  it("rejects arbitrary ZIP URL sources before touching the network", async () => {
    const store = { createImportPreview: () => { throw new Error("should not be reached"); } } as unknown as SkillStore;
    await expect(installSkillFromSource(store, {
      source: { channel: "url", value: "http://example.com/skills.zip" },
    })).rejects.toThrow("arbitrary URL skill sources are not allowed");
  });
});
