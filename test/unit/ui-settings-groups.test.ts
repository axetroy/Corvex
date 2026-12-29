// @ts-nocheck
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { partitionContextFields, sectionGroups } from "../../src/app/ui/pages/SettingsPage.js";
import { settingGroups } from "../../src/app/ui/lib/types.js";

const settingsPage = fileURLToPath(new URL("../../src/app/ui/pages/SettingsPage.tsx", import.meta.url));

/** 设置分组一旦定义就必须被某个标签页渲染，否则字段在界面上不可见。 */
describe("operations UI settings groups", () => {
  it("renders every declared setting group", () => {
    const source = readFileSync(settingsPage, "utf8");
    // 搜索页有专用组件 SearchSettingsPage，不走通用 renderGroup。
    const customRendered = new Set(["settingsGroupSearch"]);
    const missing = settingGroups
      .filter((group) => !customRendered.has(group.titleKey) && !source.includes(`renderGroup("${group.titleKey}")`))
      .map((group) => group.titleKey);
    expect(missing).toEqual([]);
  });

  it("keeps the validated field groups in sync with the rendered groups", () => {
    const declared = new Set(settingGroups.map((group) => group.titleKey));
    const validated = new Set(Object.values(sectionGroups).flat());
    expect([...validated].filter((key) => !declared.has(key))).toEqual([]);
    expect([...declared].filter((key) => !validated.has(key))).toEqual([]);
  });

  it("partitions every context field exactly once", () => {
    const fields = settingGroups.find((group) => group.titleKey === "settingsGroupContext")!.fields;
    const parts = partitionContextFields(fields);
    const keys = parts.flatMap((part) => part.fields.map((field) => field.key));
    expect(new Set(keys)).toEqual(new Set(fields.map((field) => field.key)));
    expect(keys).toHaveLength(fields.length);
    expect(parts.every((part) => part.fields.length > 0)).toBe(true);
  });
});
