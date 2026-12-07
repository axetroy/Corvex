import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchJson } from "../lib/api.js";
import { adminPath } from "../lib/routing.js";
import type { Copy, Locale } from "../lib/i18n.js";
import type { ResolvedTheme, ThemeMode } from "../lib/theme.js";
import { ThemeToggle } from "../components/ThemeToggle.js";
import { AdminPanel } from "./AdminPanel.js";
import { Loading } from "../components/common.js";
import { AdminPage } from "../components/AdminPage.js";
import { SettingsPage, type SettingsSection } from "./SettingsPage.js";
import { ExecutionConfigPanel } from "./ExecutionConfigPanel.js";
import { AdminDashboard } from "./AdminDashboard.js";
import { AdminFeedbackPage } from "./AdminFeedbackPage.js";
import { AdminActiveConversationsPage } from "./AdminActiveConversationsPage.js";
import { AdminKbaPage } from "./AdminKbaPage.js";
import { SubagentDefinitionsPage } from "./SubagentDefinitionsPage.js";
import "./AdminConsole.css";

interface Props {
  copy: Copy;
  locale: Locale;
  /** 当前 hash 路由，不含开头的 `#`。 */
  route: string;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onThemeChange: (mode: ThemeMode) => void;
  onUpdated: (value: string) => void;
  onRefresh: () => void;
}

const sections: { key: SettingsSection; labelKey: "settingsTabBasic" | "settingsTabModel" | "settingsTabGitLab" | "settingsTabWorkflow" | "settingsTabSearch" | "settingsTabStorage" | "settingsTabSkills" | "settingsTabAdvanced" | "settingsTabContext" }[] = [
  { key: "basic", labelKey: "settingsTabBasic" },
  { key: "context", labelKey: "settingsTabContext" },
  { key: "model", labelKey: "settingsTabModel" },
  { key: "gitlab", labelKey: "settingsTabGitLab" },
  { key: "workflow", labelKey: "settingsTabWorkflow" },
  { key: "search", labelKey: "settingsTabSearch" },
  { key: "storage", labelKey: "settingsTabStorage" },
  { key: "skills", labelKey: "settingsTabSkills" },
  { key: "advanced", labelKey: "settingsTabAdvanced" },
];

/** 独立管理页：左侧菜单就是设置分组与用户管理，右侧显示对应页面。 */
export function AdminConsole({
  copy,
  locale,
  route,
  themeMode,
  resolvedTheme,
  onThemeChange,
  onUpdated,
  onRefresh,
}: Props) {
  const [allowed, setAllowed] = useState<boolean>();
  // `#/admin` 与 `#/admin/dashboard` 都是管理后台首页。
  const dashboardActive = route === "admin" || route === "admin/dashboard";
  const usersActive = route === "admin/users";
  const executionsActive = route === "admin/executions";
  const activeConversationsActive = route === "admin/active-conversations";
  const kbaActive = route === "admin/kba";
  const feedbackActive = route === "admin/feedback";
  const subagentsActive = route === "admin/subagents";
  const settingsActive = sections.some((item) => route === `admin/settings/${item.key}`);
  const section = sections.find((item) => route === `admin/settings/${item.key}`)?.key ?? "basic";

  useEffect(() => {
    let active = true;
    fetchJson<{ isAdmin: boolean }>("/api/auth/me", copy)
      .then((user) => active && setAllowed(user.isAdmin))
      .catch(() => active && setAllowed(false));
    return () => {
      active = false;
    };
  }, [copy]);

  if (allowed === undefined) return <div className="admin-console-loading"><Loading>{copy.loading}</Loading></div>;
  if (!allowed) return <div className="admin-console-denied">{copy.adminDenied}</div>;

  return (
    <div className="admin-console">
      <aside className="admin-console-sidebar">
        <div className="admin-console-brand">
          <span className="admin-console-mark">C</span>
          <span>Corvex</span>
          <ThemeToggle
            mode={themeMode}
            resolved={resolvedTheme}
            copy={copy}
            onChange={onThemeChange}
            className="admin-console-theme"
          />
        </div>
        <nav className="admin-console-nav">
          <div className="admin-console-nav-group">
            <div className="admin-console-nav-label">{copy.adminNavGroupManagement}</div>
            <Link className={dashboardActive ? "active" : ""} to={adminPath("dashboard")}>
              {copy.adminDashboardTitle}
            </Link>
            <Link className={usersActive ? "active" : ""} to={adminPath("users")}>
              {copy.adminUsersTitle}
            </Link>
          </div>
          <div className="admin-console-nav-group">
            <div className="admin-console-nav-label">{copy.adminNavGroupSettings}</div>
            {sections.map((item) => (
              <Link
                key={item.key}
                className={settingsActive && section === item.key ? "active" : ""}
                to={adminPath(`settings/${item.key}`)}
              >
                {copy[item.labelKey]}
              </Link>
            ))}
          </div>
          <div className="admin-console-nav-group">
            <div className="admin-console-nav-label">{copy.adminNavGroupOperations}</div>
            <Link className={activeConversationsActive ? "active" : ""} to={adminPath("active-conversations")}>
              {copy.adminActiveTitle}
            </Link>
            <Link className={kbaActive ? "active" : ""} to={adminPath("kba")}>
              {copy.kbaAdminTitle}
            </Link>
            <Link className={executionsActive ? "active" : ""} to={adminPath("executions")}>
              {copy.adminExecutionsTitle}
            </Link>
            <Link className={feedbackActive ? "active" : ""} to={adminPath("feedback")}>
              {copy.adminFeedbackTitle}
            </Link>
            <Link className={subagentsActive ? "active" : ""} to={adminPath("subagents")}>
              {copy.adminSubagentsTitle}
            </Link>
          </div>
          <a className="admin-console-back" href="/ops">{copy.adminBackToConsole}</a>
        </nav>
      </aside>
      <main className="admin-console-main">
        {dashboardActive ? (
          <AdminDashboard copy={copy} />
        ) : usersActive ? (
          <AdminPage title={copy.adminUsersTitle} description={copy.adminHint}>
            <AdminPanel copy={copy} locale={locale} />
          </AdminPage>
        ) : executionsActive ? (
          <ExecutionConfigPanel copy={copy} onUpdated={onUpdated} />
        ) : activeConversationsActive ? (
          <AdminActiveConversationsPage copy={copy} locale={locale} />
        ) : kbaActive ? (
          <AdminKbaPage copy={copy} />
        ) : feedbackActive ? (
          <AdminFeedbackPage copy={copy} locale={locale} />
        ) : subagentsActive ? (
          <SubagentDefinitionsPage copy={copy} />
        ) : (
          <SettingsPage
            copy={copy}
            locale={locale}
            section={section}
            onUpdated={onUpdated}
            onRefresh={onRefresh}
          />
        )}
      </main>
    </div>
  );
}
