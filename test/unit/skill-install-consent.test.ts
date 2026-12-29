// @ts-nocheck
import { describe, expect, it } from "vitest";
import { hasExplicitSkillInstallConsent } from "../../src/app/skill-install-consent.js";

describe("skill install consent", () => {
  it("requires an explicit install request in the user's message", () => {
    expect(hasExplicitSkillInstallConsent("请安装这个技能 skill-creator")).toBe(true);
    expect(hasExplicitSkillInstallConsent("install the skill from vercel-labs/skills")).toBe(true);
    expect(hasExplicitSkillInstallConsent("npx skills add vercel-labs/skills")).toBe(true);
  });

  it("does not treat indirect mentions or negation as consent", () => {
    expect(hasExplicitSkillInstallConsent("what is a skill?")).toBe(false);
    expect(hasExplicitSkillInstallConsent("不要安装这个技能")).toBe(false);
    expect(hasExplicitSkillInstallConsent("请先不要 install 这个 skill")).toBe(false);
    expect(hasExplicitSkillInstallConsent("")).toBe(false);
  });
});
