import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("skill import ref field", () => {
  it("is labeled optional with a default branch", () => {
    const i18n = readFileSync("src/app/ui/lib/i18n.ts", "utf8");
    expect(i18n).toContain("Branch / tag / SHA (optional, default branch)");
    expect(i18n).toContain("分支 / 标签 / 提交（可选，留空用默认分支）");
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
