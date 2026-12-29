// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(`src/app/ui/${path}`, "utf8");
}

describe("skill manager update UI", () => {
  it("offers a single consistency check instead of two verify buttons", () => {
    const page = source("components/SkillManager.tsx");
    expect(page).toContain("checkConsistency()");
    expect(page).toContain("skillCheckConsistency");
    expect(page).not.toContain("verifyLock(");
    expect(page).not.toContain("skillVerifyFrozen");
  });

  it("checks updates and applies them through the existing import flow", () => {
    const page = source("components/SkillManager.tsx");
    expect(page).toContain("checkUpdates()");
    expect(page).toContain("skillUpdateCheck");
    expect(page).toContain('${base}/update/check');
    expect(page).toContain('${base}/update/prepare');
    expect(page).toContain("selected: [selected], overwrite: true");
    expect(page).toContain("skillUpdateLocalModified");
  });
});
