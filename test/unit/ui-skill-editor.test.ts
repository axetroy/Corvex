// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../../src/app/ui/components/SkillEditor.tsx", import.meta.url), "utf8");

describe("skill editor", () => {
  it("syncs external value changes into the Monaco model", () => {
    // Modal 在多次编辑之间复用；切换技能时 document prop 会变化，
    // 若只靠挂载时创建的 model，弹窗会继续显示上一个技能的内容。
    expect(source).toContain('useEffect(() => {');
    expect(source).toContain('if (!model || model.getValue() === value) return;');
    expect(source).toContain('model.setValue(value);');
  });
});
