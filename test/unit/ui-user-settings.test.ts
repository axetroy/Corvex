// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("user-facing settings entry points", () => {
  it("shows settings and scheduled tasks directly in the sidebar", () => {
    const app = source("src/app/ui/App.tsx");
    expect(app).toContain('className="sidebar-quick-nav"');
    expect(app).toContain('navigate("/settings")');
    expect(app).toContain('navigate("/scheduled-tasks")');
    // 常用入口不再藏在账号 More 下拉里。
    expect(app).not.toContain('{ key: "settings", icon: <SettingsIcon />');
    expect(app).not.toContain('{ key: "scheduled", icon: <ScheduleIcon />');
    expect(app).toContain("{ key: \"logout\", icon: <LogoutIcon />");
    expect(app).toContain("onLocaleChange={changeLocale}");
    expect(app).toContain("onThemeChange={changeTheme}");
  });

  it("opens the model tab directly from the composer model picker", () => {
    const picker = source("src/app/ui/components/ComposerModelPicker.tsx");
    expect(picker).toContain("useNavigate");
    expect(picker).toContain('settingsPath("model")');
    expect(picker).toContain("popupRender");
    expect(picker).toContain("composer-model-manage");
    expect(picker).toContain("composerModelManage");
    // 没有模型时也要能打开面板，否则到不了管理入口。
    expect(picker).not.toContain("disabled={disabled || switching || !hasModels}");
    expect(picker).toContain("disabled={disabled || switching}");
    const page = source("src/app/ui/pages/UserSettingsPage.tsx");
    expect(page).toContain("useSearchParams");
    expect(page).toContain('searchParams.get("tab")');
    expect(page).toContain("defaultActiveKey={defaultTab}");
  });

  it("syncs language and theme with the server after login", () => {
    const app = source("src/app/ui/App.tsx");
    expect(app).toContain('fetch("/api/ops/me/preferences", { cache: "no-store" })');
    expect(app).toContain('method: "PUT"');
    expect(app).toContain("preferencesTouchedRef.current");
    expect(app).toContain("preferencesRef.current");
  });

  it("splits personal settings into preferences, model and skill tabs", () => {
    const page = source("src/app/ui/pages/UserSettingsPage.tsx");
    expect(page).toContain('import { Segmented, Switch, Tabs, Typography } from "antd";');
    expect(page).toContain('key: "model"');
    expect(page).toContain('key: "skills"');
    expect(page).toContain('key: "preferences"');
    expect(page).toContain("<Segmented");
    expect(page).toContain("onLocaleChange(value as LocaleMode)");
    expect(page).toContain("onThemeChange(value as ThemeMode)");
    expect(page).toContain('<ModelManager copy={copy} scope="user"');
    expect(page).toContain('<SkillManager copy={copy} scope="personal" />');
  });

  it("uses only theme variables in the new styles", () => {
    const css = readFileSync(new URL("../../src/app/ui/styles.css", import.meta.url), "utf8");
    const block = css.slice(css.indexOf(".sidebar-quick-nav"), css.indexOf(".setup-page"));
    expect(block).toContain("var(--text-secondary)");
    expect(block).toContain("var(--bg-hover)");
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    const pageCss = source("src/app/ui/pages/UserSettingsPage.css");
    expect(pageCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe("sticky question preference", () => {
  it("exposes a switch and applies it to the user bubble", () => {
    const settings = readFileSync("src/app/ui/pages/UserSettingsPage.tsx", "utf8");
    expect(settings).toContain("userPrefStickyQuestion");
    expect(settings).toContain("<Switch");
    expect(settings).toContain("onStickyQuestionChange");
    const page = readFileSync("src/app/ui/pages/ConversationsPage.tsx", "utf8");
    expect(page).toContain("stickyQuestion && message.role === \"user\"");
    const app = readFileSync("src/app/ui/App.tsx", "utf8");
    expect(app).toContain("changeStickyQuestion");
    expect(app).toContain("stickyQuestion={stickyQuestion}");
  });
});
