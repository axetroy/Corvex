import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("knowledge authentication UI", () => {
  const gate = source("src/app/ui/pages/KbaGate.tsx");

  it("clears answers and errors when a new challenge arrives", () => {
    // 换一组题后 challenge/题 id 变化，必须重置派生状态，否则旧答案按 index 留着必然答错。
    expect(gate).toContain("questionSignature");
    expect(gate).toContain("setAnswers(questions.map(() => \"\"))");
    expect(gate).toContain("setError(\"\")");
    expect(gate).not.toContain("useEffect(() => {\n    setAnswers");
  });
  const admin = source("src/app/ui/pages/AdminKbaPage.tsx");
  const app = source("src/app/ui/App.tsx");

  it("shows each question with a hint and submits answers before OAuth", () => {
    expect(gate).toContain("kbaHintLabel");
    expect(gate).toContain("item.hint");
    expect(gate).toContain("challenge");
    expect(gate).toContain("kbaRefreshQuestions");
    expect(gate).toContain("retryAfterSeconds");
    expect(gate).toContain("copy.kbaLocked");
    expect(app).toContain("authStatus?.kbaRequired");
    expect(app).toContain("<KbaGate");
  });

  it("lets admins configure 3 questions, hints and answers", () => {
    expect(admin).toContain('"/api/ops/admin/kba"');
    expect(admin).toContain("kbaAdminHintPlaceholder");
    expect(admin).toContain("kbaAdminAnswerPlaceholder");
    expect(admin).toContain("kbaAdminAdd");
    expect(admin).toContain("kbaAdminRemove");
    expect(admin).toContain("<Input.Password");
  });

  it("ships matching copy in both languages", () => {
    for (const path of ["src/app/ui/lib/i18n.en.ts", "src/app/ui/lib/i18n.zh.ts"]) {
      const copy = source(path);
      expect(copy).toContain("kbaHintLabel:");
      expect(copy).toContain("kbaAdminTitle:");
      expect(copy).toContain("kbaAdminHintPlaceholder:");
      expect(copy).toContain("kbaLocked:");
    }
  });
});
