import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { ConfigProvider, Dropdown, theme as antdThemeApi } from "antd";
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import enUSLocale from "antd/locale/en_US";
import zhCNLocale from "antd/locale/zh_CN";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { Loading } from "./components/common.js";
import { UserAvatar } from "./components/UserAvatar.js";
import { ThemeToggle } from "./components/ThemeToggle.js";
import { NotificationToggle } from "./components/NotificationToggle.js";
import {
  AdminIcon,
  LanguageIcon,
  LogoutIcon,
  MoreIcon,
  ScheduleIcon,
  SidebarCollapseIcon,
  SettingsIcon,
  SidebarExpandIcon,
} from "./components/icons.js";
import { ConversationNavList } from "./components/ConversationNavList.js";
import { FeedbackWidget } from "./components/FeedbackWidget.js";
import { KbaGate } from "./pages/KbaGate.js";
import { fetchJson } from "./lib/api.js";
import { formatDate } from "./lib/format.js";
import { en, resolveLocale, resolveLocaleMode, zhCN } from "./lib/i18n.js";
import type { LocaleMode } from "./lib/i18n.js";
import type { UserPreferences } from "./lib/types.js";
import { conversationsPath, pageKindOf, safeDecodeURIComponent } from "./lib/routing.js";
import { prefersDark, readThemeMode, resolveTheme, resolveThemeMode, saveThemeMode, type ThemeMode } from "./lib/theme.js";
import { readThemeColor } from "./lib/themeColor.js";

// 各路由页面按需加载，让首屏只包含外壳，其余页面在导航时再取用。
// 落地页、管理台与安装向导同样按需加载：它们各自很大，且只有对应入口才用得到。
const LandingPage = lazy(() => import("./pages/LandingPage.js").then((module) => ({ default: module.LandingPage })));
const AdminConsole = lazy(() => import("./pages/AdminConsole.js").then((module) => ({ default: module.AdminConsole })));
const SetupPage = lazy(() => import("./pages/SetupPage.js").then((module) => ({ default: module.SetupPage })));
const ConversationsPage = lazy(() => import("./pages/ConversationsPage.js").then((module) => ({ default: module.ConversationsPage })));
const UserSettingsPage = lazy(() => import("./pages/UserSettingsPage.js").then((module) => ({ default: module.UserSettingsPage })));
const ScheduledTasksPage = lazy(() => import("./pages/ScheduledTasksPage.js").then((module) => ({ default: module.ScheduledTasksPage })));

/** localStorage 中保存语言偏好的键名。 */
const localePreferenceKey = "corvex-ops-locale-mode";
/** 旧版本保存具体语言的键名，仅用于迁移已手动选过语言的用户。 */
const legacyLocalePreferenceKey = "corvex-ops-locale";
/** localStorage 中保存侧边栏展开状态的键名。 */
const navigationPreferenceKey = "corvex-ops-navigation-collapsed";
/** 读取浏览器按偏好顺序提供的语言候选。 */
function currentBrowserLanguages(): string[] {
  return [...(window.navigator.languages ?? []), window.navigator.language ?? ""];
}
/** Agent 控制台自动刷新间隔（毫秒）。 */
const refreshIntervalMs = 15_000;
/** Server 为当前 HTML 响应生成的 CSP nonce，供 Ant Design 样式标签使用。 */
const cspNonce = document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce;

/** 读取语言偏好；没有偏好时跟随系统，旧版本的具体语言视为手动选择。 */
function readLocaleMode(): LocaleMode {
  try {
    return resolveLocaleMode(
      window.localStorage.getItem(localePreferenceKey) ?? "",
      window.localStorage.getItem(legacyLocalePreferenceKey) ?? "",
    );
  } catch (error) {
    window.console.warn("read agent console language preference failed", error);
    return "system";
  }
}

/** 保存语言偏好；隐私模式等场景下写入失败只记录告警。 */
function saveLocaleMode(mode: LocaleMode): void {
  try {
    window.localStorage.setItem(localePreferenceKey, mode);
  } catch (error) {
    window.console.warn("save agent console language preference failed", error);
  }
}

/** 读取已保存的侧边栏收起状态；未保存时在窄视口下默认收起。 */
function readNavigationCollapsed(): boolean {
  try {
    const saved = window.localStorage.getItem(navigationPreferenceKey);
    if (saved !== null) return saved === "true";
  } catch (error) {
    window.console.warn("read agent console navigation preference failed", error);
  }
  return window.innerWidth < 700;
}

/** 保存侧边栏收起状态；写入失败只记录告警。 */
function saveNavigationCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(navigationPreferenceKey, String(collapsed));
  } catch (error) {
    window.console.warn("save agent console navigation preference failed", error);
  }
}

function ConversationRoute(props: Omit<ComponentProps<typeof ConversationsPage>, "conversationId">) {
  const { id } = useParams();
  return <ConversationsPage {...props} conversationId={id ?? ""} />;
}

interface AuthStatus {
  authenticated: boolean;
  oauthConfigured: boolean;
  setupRequired: boolean;
  /** 知识问答已启用且当前访客尚未通过。 */
  kbaRequired: boolean;
}

interface KbaQuestionView {
  id: string;
  question: string;
  hint: string;
}

/** Agent 控制台根组件：可折叠侧边栏、语言切换、自动刷新与路由分发。 */
export function App() {
  const [localeMode, setLocaleMode] = useState<LocaleMode>(readLocaleMode);
  const [browserLanguages, setBrowserLanguages] = useState<string[]>(currentBrowserLanguages);
  const locale = localeMode === "system" ? resolveLocale(browserLanguages) : localeMode;
  const copy = locale === "zh-CN" ? zhCN : en;
  // 路由守卫：受保护页面在确认登录状态前不渲染，避免闪一下工作台再跳登录。
  const [authStatus, setAuthStatus] = useState<AuthStatus>();
  const [kbaQuestions, setKbaQuestions] = useState<KbaQuestionView[]>([]);
  const [kbaChallenge, setKbaChallenge] = useState("");
  const [navigationCollapsed, setNavigationCollapsed] = useState<boolean>(() => readNavigationCollapsed());
  const [themeMode, setThemeMode] = useState<ThemeMode>(readThemeMode);
  const [stickyQuestion, setStickyQuestion] = useState(true);
  const [systemDark, setSystemDark] = useState<boolean>(prefersDark);
  const resolvedTheme = resolveTheme(themeMode, systemDark);
  // 同步把主题写到 html 上，CSS 变量立即生效；下面的 antd token 才能读到正确的 --primary。
  // 放在渲染期而不是 useEffect，避免主题切换那一帧读到上一个主题的颜色。
  document.documentElement.dataset.theme = resolvedTheme;
  // 偏好以服务端为准；本地 localStorage 仅作为未登录时的缓存与快速首屏。
  const preferencesRef = useRef({ localeMode, themeMode, stickyQuestion: true });
  const preferencesTouchedRef = useRef(false);
  const location = useLocation();
  const navigate = useNavigate();
  const route = location.pathname.replace(/^\/+/, "");
  const pageKind = pageKindOf(location.pathname);
  useEffect(() => {
    if (!window.location.pathname.startsWith("/ops")) return;
    let active = true;
    fetch("/api/auth/status", { cache: "no-store" })
      .then((response) => response.json() as Promise<AuthStatus>)
      .then((status) => { if (active) setAuthStatus(status); })
      .catch(() => {
        // 检查失败按「需要登录」处理，让跳转登录兜底，而不是渲染受保护界面。
        if (active) setAuthStatus({ authenticated: false, oauthConfigured: true, setupRequired: false, kbaRequired: false });
      });
    return () => { active = false; };
  }, []);

  // 门禁启用时由服务端随机抽题；前端只拿到抽中的题与签名凭证，看不到完整题库。
  const loadKbaQuestions = useCallback(async (): Promise<void> => {
    try {
      const result = await fetchJson<{ questions: KbaQuestionView[]; challenge: string }>(
        "/api/auth/kba/questions", copy,
      );
      setKbaQuestions(result.questions ?? []);
      setKbaChallenge(result.challenge ?? "");
    } catch {
      // 换题按钮走这里：吞掉网络错误，避免 void 调用变成未处理拒绝。
      // 保留当前题目，用户可重试；服务端 challenge 短时有效，过期后提交会明确报错。
    }
  }, [copy]);
  useEffect(() => {
    if (!authStatus?.kbaRequired) {
      setKbaQuestions([]);
      setKbaChallenge("");
      return;
    }
    let active = true;
    fetchJson<{ questions: KbaQuestionView[]; challenge: string }>("/api/auth/kba/questions", copy)
      .then((result) => {
        if (!active) return;
        setKbaQuestions(result.questions ?? []);
        setKbaChallenge(result.challenge ?? "");
      })
      .catch(() => { if (active) setKbaQuestions([]); });
    return () => { active = false; };
  }, [authStatus?.kbaRequired, copy]);

  useEffect(() => {
    // KBA 在 OAuth 之前：尚未答题时跳 OAuth 会绕过门禁。
    if (authStatus && !authStatus.authenticated && !authStatus.setupRequired && !authStatus.kbaRequired) {
      window.location.assign("/auth/gitlab");
    }
  }, [authStatus]);

  // 登录后以服务端偏好覆盖本地缓存：换设备/换浏览器也使用同一份语言与主题设置。
  useEffect(() => {
    if (!authStatus?.authenticated) return;
    let active = true;
    fetch("/api/ops/me/preferences", { cache: "no-store" })
      .then((response) => response.ok ? response.json() as Promise<UserPreferences> : undefined)
      .then((preferences) => {
        if (!active || !preferences || preferencesTouchedRef.current) return;
        const nextLocale = resolveLocaleMode(preferences.localeMode, "");
        const nextTheme = resolveThemeMode(preferences.themeMode);
        const nextSticky = preferences.stickyQuestion !== false;
        preferencesRef.current = { localeMode: nextLocale, themeMode: nextTheme, stickyQuestion: nextSticky };
        saveLocaleMode(nextLocale);
        saveThemeMode(nextTheme);
        setLocaleMode(nextLocale);
        setThemeMode(nextTheme);
        setStickyQuestion(nextSticky);
      })
      .catch((error: unknown) => window.console.warn("load user preferences failed", error));
    return () => { active = false; };
  }, [authStatus?.authenticated]);

  // 页面与筛选条件都来自地址栏，刷新或分享链接后视图保持不变。
  // 首次安装时把控制台重定向到 /setup；服务端只让 API 返回 setupRequired。
  useEffect(() => {
    if (!window.location.pathname.startsWith("/ops")) return;
    let active = true;
    fetch("/api/setup/status")
      .then((response) => response.json() as Promise<{ configured: boolean }>)
      .then((status) => {
        if (active && !status.configured && location.pathname !== "/setup") {
          navigate("/setup");
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [location.pathname, navigate]);

  const routeId = route.includes("/") ? safeDecodeURIComponent(route.slice(route.indexOf("/") + 1)) : "";
  const [updated, setUpdated] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [account, setAccount] = useState<{ username: string; name: string; avatarUrl: string; isAdmin: boolean }>();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // 安装未完成时没有会话，不能请求 /api/auth/me：401 会被通用处理器送到 /auth/gitlab，
    // 而 OAuth 尚未配置，于是用户看到 "GitLab OAuth is not configured" 而不是安装向导。
    if (!authStatus?.authenticated) {
      setAccount(undefined);
      return;
    }
    let active = true;
    fetchJson<{ username: string; name: string; avatarUrl: string; isAdmin: boolean }>("/api/auth/me", copy)
      .then((user) => active && setAccount(user))
      .catch(() => active && setAccount(undefined));
    return () => {
      active = false;
    };
  }, [authStatus?.authenticated, copy]);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = copy.documentTitle;
  }, [locale, copy]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // 跟随系统时实时响应浏览器语言顺序变化。
  useEffect(() => {
    const update = () => setBrowserLanguages(currentBrowserLanguages());
    window.addEventListener("languagechange", update);
    return () => window.removeEventListener("languagechange", update);
  }, []);

  // 15s 轮询 tick 在标签页不可见时跳过：后台重渲染没有意义，回到前台补一次。
  useEffect(() => {
    let lastTick = Date.now();
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      lastTick = Date.now();
      setRefreshToken((value) => value + 1);
    }, refreshIntervalMs);
    const onVisibilityChange = () => {
      // 回到前台且距上次刷新已隔一个周期时，立即补一次，而不是等到下一个 tick。
      if (!document.hidden && Date.now() - lastTick >= refreshIntervalMs) setRefreshToken((value) => value + 1);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // 未知路由回到对话页，避免停留在空白页。
  useEffect(() => {
    if (pageKind === "unknown" && !route.startsWith("admin") && route !== "setup") navigate("/conversations", { replace: true });
  }, [pageKind, route, navigate]);

  const refresh = useCallback(() => setRefreshToken((value) => value + 1), []);
  const logout = useCallback(async () => {
    await fetch("/auth/logout", { method: "POST" });
    window.location.href = "/";
  }, []);
  const handleUpdated = useCallback((value: string) => setUpdated(value), []);
  const updateConversationRoute = useCallback((conversationId: string) => {
    const target = conversationsPath(conversationId);
    if (location.pathname !== target) navigate(target);
  }, [location.pathname, navigate]);

  const toggleNavigation = useCallback(() => {
    setNavigationCollapsed((value) => {
      saveNavigationCollapsed(!value);
      return !value;
    });
  }, []);

  const persistServerPreferences = useCallback((patch: {
    localeMode?: LocaleMode;
    themeMode?: ThemeMode;
    stickyQuestion?: boolean;
  }) => {
    const merged = { ...preferencesRef.current, ...patch };
    preferencesRef.current = merged;
    saveLocaleMode(merged.localeMode);
    saveThemeMode(merged.themeMode);
    void fetch("/api/ops/me/preferences", {
      method: "PUT",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(merged),
      cache: "no-store",
    }).catch((error: unknown) => window.console.warn("save user preferences failed", error));
  }, []);

  const changeLocale = useCallback((value: string) => {
    const next = resolveLocaleMode(value, "");
    preferencesTouchedRef.current = true;
    setLocaleMode(next);
    persistServerPreferences({ localeMode: next });
  }, [persistServerPreferences]);

  const changeTheme = useCallback((value: ThemeMode) => {
    preferencesTouchedRef.current = true;
    setThemeMode(value);
    persistServerPreferences({ themeMode: value });
  }, [persistServerPreferences]);

  const changeStickyQuestion = useCallback((value: boolean) => {
    preferencesTouchedRef.current = true;
    setStickyQuestion(value);
    persistServerPreferences({ stickyQuestion: value });
  }, [persistServerPreferences]);

  const languageOptions = [
    { value: "system", label: copy.languageSystem },
    { value: "en", label: "English" },
    { value: "zh-CN", label: "简体中文" },
  ];
  const languageMenuItems = languageOptions.map((option) => ({ key: option.value, label: option.label }));
  const updatedText = updated ? copy.updatedTemplate.replace("{value}", formatDate(updated, copy, locale)) : "";

  const theme = useMemo(
    () => ({
      algorithm: resolvedTheme === "dark" ? antdThemeApi.darkAlgorithm : antdThemeApi.defaultAlgorithm,
      token: {
        // 颜色只有 theme.css 一个来源；antd token 需要字面量，运行时从 CSS 变量读取。
        colorPrimary: readThemeColor("--primary", resolvedTheme === "dark" ? "#4a9fe0" : "#1769aa"),
        borderRadius: 6,
        fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
      },
      components: { Menu: { collapsedWidth: 60, itemHeight: 40 } },
    }),
    [resolvedTheme],
  );

  // 知识问答门禁：未通过前只渲染答题页，工作台与 API 都由服务端拦截。
  if (authStatus?.kbaRequired) {
    return (
      <ConfigProvider locale={locale === "zh-CN" ? zhCNLocale : enUSLocale} csp={cspNonce ? { nonce: cspNonce } : undefined} theme={theme}>
        {kbaQuestions.length === 3 ? (
          <KbaGate
            copy={copy}
            questions={kbaQuestions}
            challenge={kbaChallenge}
            onRefreshQuestions={loadKbaQuestions}
            onVerified={() => {
              setAuthStatus((current) => current ? { ...current, kbaRequired: false } : current);
              setRefreshToken((value) => value + 1);
            }}
          />
        ) : (
          <div style={{ display: "grid", minHeight: "100vh", placeItems: "center" }}>
            <Loading>{copy.loading}</Loading>
          </div>
        )}
      </ConfigProvider>
    );
  }

  // 公开首页是唯一的 pathname 路由；其余界面都在 /ops 下用 hash 路由。
  if (window.location.pathname === "/") {
    return (
      <ConfigProvider locale={locale === "zh-CN" ? zhCNLocale : enUSLocale} csp={cspNonce ? { nonce: cspNonce } : undefined} theme={theme}>
        <Suspense fallback={<div style={{ display: "grid", minHeight: "100vh", placeItems: "center" }}><Loading>{copy.loading}</Loading></div>}>
          <LandingPage copy={copy} locale={locale} onLocaleChange={changeLocale} />
        </Suspense>
      </ConfigProvider>
    );
  }

  // 受保护页面：状态未知、需要登录或尚未完成安装时都不渲染工作台。
  if (!authStatus || (!authStatus.authenticated && (!authStatus.setupRequired || route !== "setup"))) {
    return (
      <ConfigProvider locale={locale === "zh-CN" ? zhCNLocale : enUSLocale} csp={cspNonce ? { nonce: cspNonce } : undefined} theme={theme}>
        <div style={{ display: "grid", minHeight: "100vh", placeItems: "center" }}>
          <Loading>{copy.loading}</Loading>
        </div>
      </ConfigProvider>
    );
  }

  // 管理页与安装向导都是 hash 路由，切换时不刷新页面。
  if (route.startsWith("admin")) {
    return (
      <ConfigProvider locale={locale === "zh-CN" ? zhCNLocale : enUSLocale} csp={cspNonce ? { nonce: cspNonce } : undefined} theme={theme}>
        <Suspense fallback={<div style={{ display: "grid", minHeight: "100vh", placeItems: "center" }}><Loading>{copy.loading}</Loading></div>}>
          <AdminConsole
            copy={copy}
            locale={locale}
            route={route}
            themeMode={themeMode}
            resolvedTheme={resolvedTheme}
            onThemeChange={changeTheme}
            onUpdated={handleUpdated}
            onRefresh={refresh}
          />
          <FeedbackWidget copy={copy} />
        </Suspense>
      </ConfigProvider>
    );
  }

  if (route === "setup") {
    return (
      <ConfigProvider locale={locale === "zh-CN" ? zhCNLocale : enUSLocale} csp={cspNonce ? { nonce: cspNonce } : undefined} theme={theme}>
        <Suspense fallback={<div style={{ display: "grid", minHeight: "100vh", placeItems: "center" }}><Loading>{copy.loading}</Loading></div>}>
          <SetupPage copy={copy} />
        </Suspense>
      </ConfigProvider>
    );
  }

  return (
    <ConfigProvider
      locale={locale === "zh-CN" ? zhCNLocale : enUSLocale}
      csp={cspNonce ? { nonce: cspNonce } : undefined}
      theme={theme}
    >
      <div className="app-shell">
        <a
          className="skip-link"
          href="#app"
          onClick={(event) => {
            event.preventDefault();
            mainRef.current?.focus();
          }}
        >
          {copy.skipToContent}
        </a>
        <aside className={`sidebar${navigationCollapsed ? " sidebar-collapsed" : ""}`} aria-label={copy.navLabel}>
          <div className="sidebar-head">
            <a className="brand" href="#conversations" aria-label={copy.brandLabel}>
              <span className="brand-mark">C</span>
              <span className="brand-name">
                Corvex <small>GITLAB AGENT</small>
              </span>
            </a>
            <Dropdown
              placement="bottomRight"
              trigger={["click"]}
              menu={{
                selectedKeys: [localeMode],
                items: languageMenuItems,
                onClick: ({ key }) => changeLocale(key),
              }}
            >
              <button type="button" className="sidebar-language" aria-label={copy.languageLabel} title={copy.languageLabel}>
                <LanguageIcon />
              </button>
            </Dropdown>
            <ThemeToggle
              mode={themeMode}
              resolved={resolvedTheme}
              copy={copy}
              onChange={changeTheme}
              className="sidebar-theme"
            />
            <NotificationToggle copy={copy} className="sidebar-notifications" />
            <button
              type="button"
              className="sidebar-toggle"
              onClick={toggleNavigation}
              aria-label={copy.toggleNavigation}
              aria-expanded={!navigationCollapsed}
              title={copy.toggleNavigation}
            >
              {navigationCollapsed ? <SidebarExpandIcon /> : <SidebarCollapseIcon />}
            </button>
          </div>
          {/* 常用入口直接露出，不再藏在账号下拉里；收起侧栏时只留图标。 */}
          <nav className="sidebar-quick-nav" aria-label={copy.userQuickNavLabel}>
            <button
              type="button"
              className={`sidebar-quick-link${route === "settings" ? " is-active" : ""}`}
              title={copy.navSettings}
              onClick={() => navigate("/settings")}
            >
              <SettingsIcon aria-hidden="true" />
              <span>{copy.navSettings}</span>
            </button>
            <button
              type="button"
              className={`sidebar-quick-link${route === "scheduled-tasks" ? " is-active" : ""}`}
              title={copy.scheduledTaskTitle}
              onClick={() => navigate("/scheduled-tasks")}
            >
              <ScheduleIcon aria-hidden="true" />
              <span>{copy.scheduledTaskTitle}</span>
            </button>
          </nav>
          {/* 会话列表就是主导航；收起侧栏时完全隐藏，避免挤成一条。 */}
          <div className={`sidebar-conversation-nav${navigationCollapsed ? " is-hidden" : ""}`}>
            <ConversationNavList
              conversationId={routeId}
              copy={copy}
              locale={locale}
              refreshToken={refreshToken}
              collapsed={navigationCollapsed}
              onConversationChange={updateConversationRoute}
              onRefresh={refresh}
            />
          </div>
          {account ? (
            <div className="sidebar-account-panel">
              <UserAvatar
                className="user-avatar"
                name={account.name}
                username={account.username}
                avatarUrl={account.avatarUrl}
              />
              <span className="sidebar-account-text">
                <span className="sidebar-account-name">{account.name || account.username}</span>
                <span className="sidebar-account-username">@{account.username}</span>
              </span>
              <Dropdown
                trigger={["click"]}
                placement="topRight"
                menu={{
                  items: [
                    ...(account.isAdmin
                      ? [{ key: "admin", icon: <AdminIcon />, label: copy.adminEntry }]
                      : []),
                    { type: "divider" as const },
                    { key: "logout", icon: <LogoutIcon />, label: copy.logout, danger: true },
                  ],
                  onClick: ({ key }) => {
                    if (key === "admin") window.open("/ops#/admin/dashboard", "_blank", "noopener");
                    else if (key === "logout") void logout();
                  },
                }}
              >
                <button
                  type="button"
                  className="sidebar-account-more"
                  aria-label={copy.accountMenu}
                  title={copy.accountMenu}
                >
                  <MoreIcon />
                </button>
              </Dropdown>
            </div>
          ) : null}
        </aside>
        {updatedText ? <span id="updated" className="updated">{updatedText}</span> : null}
        <main id="app" className={`content${pageKind === "conversations" ? " content-full" : ""}`} ref={mainRef} tabIndex={-1}>
          <ErrorBoundary key={pageKind === "conversations" ? "conversations" : route} copy={copy}>
            <Suspense fallback={<Loading>{copy.loading}</Loading>}>
              <Routes>
                <Route path="/settings" element={
                  <UserSettingsPage
                    copy={copy}
                    onChanged={refresh}
                    localeMode={localeMode}
                    themeMode={themeMode}
                    onLocaleChange={changeLocale}
                    onThemeChange={changeTheme}
                    stickyQuestion={stickyQuestion}
                    onStickyQuestionChange={changeStickyQuestion}
                  />
                } />
                <Route path="/scheduled-tasks" element={
                  <ScheduledTasksPage
                    copy={copy}
                    locale={locale}
                    onNavigateToConversations={() => navigate(conversationsPath())}
                  />
                } />
                <Route
                  path="/conversations"
                  element={
                    <ConversationsPage
                      conversationId=""
                      copy={copy}
                      locale={locale}
                      refreshToken={refreshToken}
                      stickyQuestion={stickyQuestion}
                      onUpdated={handleUpdated}
                      onRefresh={refresh}
                      onConversationChange={updateConversationRoute}
                    />
                  }
                />
                <Route
                  path="/conversations/:id"
                  element={
                    <ConversationRoute
                      copy={copy}
                      locale={locale}
                      refreshToken={refreshToken}
                      stickyQuestion={stickyQuestion}
                      onUpdated={handleUpdated}
                      onRefresh={refresh}
                      onConversationChange={updateConversationRoute}
                    />
                  }
                />
                <Route path="*" element={<Navigate to="/conversations" replace />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </main>
        <FeedbackWidget copy={copy} conversationId={routeId || undefined} />
      </div>
    </ConfigProvider>
  );
}
