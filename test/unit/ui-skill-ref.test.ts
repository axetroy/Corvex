// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("skill import ref field", () => {
  it("is labeled optional with a default branch", () => {
    // 文案已拆分到 i18n.en.ts / i18n.zh.ts，两个文件都要校验。
    const i18nEn = readFileSync("src/app/ui/lib/i18n.en.ts", "utf8");
    const i18nZh = readFileSync("src/app/ui/lib/i18n.zh.ts", "utf8");
    expect(i18nEn).toContain("Branch / tag / SHA (optional, default branch)");
    expect(i18nZh).toContain("分支 / 标签 / 提交（可选，留空用默认分支）");
    const dialog = readFileSync("src/app/ui/components/SkillImportDialog.tsx", "utf8");
    expect(dialog).toContain("value={ref}");
    expect(dialog).not.toContain("required");
    expect(dialog).toContain('className="skill-import-field"');
    expect(dialog).toContain("copy.skillImportSourceLabel");
    expect(dialog).toContain("copy.skillImportRefLabel");
    expect(dialog).toContain("copy.skillImportPathLabel");
    expect(dialog).toContain('className={`skill-import-dropzone');
    expect(dialog).toContain("onDrop=");
    expect(dialog).toContain("dataTransfer.files");
    expect(dialog).toContain("width={720}");
    expect(dialog).toContain("copy.skillImportClose");
    expect(dialog).toContain("copy.skillImportPreview");
    expect(dialog).toContain("type=\"primary\"");
  });
});
