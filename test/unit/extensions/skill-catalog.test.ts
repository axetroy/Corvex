// @ts-nocheck
import { describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { buildSkillCatalogSection, createSkillCatalogExtension, type SkillCatalogEntry } from "../../../src/agent/extensions/skill/catalog.js";

const entries: SkillCatalogEntry[] = [
  {
    name: "review",
    description: "Review <changes> & code",
    location: "skill://managed/review/SKILL.md",
    baseDir: "skill://managed/review",
  },
];

describe("managed skill catalog", () => {
  it("advertises only metadata and virtual skill:// URIs", () => {
    const section = buildSkillCatalogSection(entries, "en");
    expect(section).toContain("<available_skills>");
    expect(section).toContain("<name>review</name>");
    expect(section).toContain("&lt;changes&gt; &amp; code");
    expect(section).toContain("skill://managed/review/SKILL.md");
    expect(section).toContain("read_file");
    // 不暴露宿主绝对路径。
    expect(section).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\//);
  });

  it("writes the section into the system prompt", () => {
    let captured = "";
    // 直接验证扩展写入的 section key，避免依赖 Pi 的事件总线。
    const api = {
      on: (_event: string, handler: (event: { systemPromptOptions: { sections: Record<string, string> } }) => void) => {
        const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
        handler(event);
        captured = event.systemPromptOptions.sections.skills ?? "";
      },
    } as unknown as ExtensionAPI;
    createSkillCatalogExtension(buildSkillCatalogSection(entries, "en"))(api);
    expect(captured).toContain("<available_skills>");
  });

  it("surfaces allowed-tools as a hint without treating it as a grant", () => {
    const section = buildSkillCatalogSection([{ ...entries[0]!, allowedTools: "read_file search_text" }], "en");
    expect(section).toContain("[declared tools: read_file search_text]");
    expect(section).toContain("Use read_file");
  });

  it("shortens descriptions instead of dropping them all when the catalog is large", () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      name: `skill-${String(index).padStart(2, "0")}`,
      description: "x".repeat(2_000),
      location: `skill://managed/skill-${index}/SKILL.md`,
      baseDir: `skill://managed/skill-${index}`,
    }));
    const section = buildSkillCatalogSection(many, "en");
    expect(section.length).toBeLessThanOrEqual(16_000 + 600);
    expect(section).toContain("descriptions are shortened");
    expect(section).toContain("<description>");
    expect(section).not.toContain("x".repeat(600));
    expect(section).toContain("20 more skills omitted");
    const one = buildSkillCatalogSection([many[0]!], "en");
    expect(one).toContain("<description>");
    expect(one).not.toContain("x".repeat(600));
  });

  it("keeps useful descriptions for a realistic set of global and personal skills", () => {
    const realistic = [
      ...Array.from({ length: 9 }, (_, index) => ({
        name: `global-${String(index).padStart(2, "0")}`,
        description: `[global] ${"Useful global skill. ".repeat(14)}`,
        location: `skill://skills/global-${index}/SKILL.md`,
        baseDir: `skill://skills/global-${index}`,
      })),
      ...Array.from({ length: 9 }, (_, index) => ({
        name: index === 0 ? "github-cdn-redirect" : `personal-${String(index).padStart(2, "0")}`,
        description: `[personal] ${index === 0 ? "Redirect GitHub file reads to jsDelivr CDN URLs." : "A personal skill. ".repeat(14)}`,
        location: `skill://user/github-cdn-redirect/SKILL.md`,
        baseDir: `skill://user/github-cdn-redirect`,
      })),
    ];
    const section = buildSkillCatalogSection(realistic, "en");
    expect(section).toContain("<description>");
    expect(section).not.toContain("descriptions are shortened");
    expect(section).toContain("Redirect GitHub file reads to jsDelivr CDN URLs");
    expect(section.indexOf("[global]")).toBeLessThan(section.indexOf("[personal]"));
  });

  it("returns an empty section when there are no model-invocable skills", () => {
    expect(buildSkillCatalogSection([], "zh-CN")).toBe("");
  });
});
