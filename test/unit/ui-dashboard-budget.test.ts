// @ts-nocheck
import { describe, expect, it } from "vitest";
import { budgetPercent } from "../../src/app/ui/lib/format.js";

describe("dashboard daily-usage budget progress", () => {
  it("returns null when no budget is configured", () => {
    expect(budgetPercent(0, 0)).toBeNull();
    expect(budgetPercent(1_234, 0)).toBeNull();
    expect(budgetPercent(10, -1)).toBeNull();
  });

  it("computes the rounded percentage", () => {
    expect(budgetPercent(25, 100)).toBe(25);
    expect(budgetPercent(1, 3)).toBe(33);
  });

  it("caps overspend at 100% so the progress bar cannot overflow", () => {
    expect(budgetPercent(150, 100)).toBe(100);
    expect(budgetPercent(10_000, 1)).toBe(100);
  });
});
