import { Segmented, Switch, Tabs, Typography } from "antd";
import { useSearchParams } from "react-router-dom";
import type { Copy, LocaleMode } from "../lib/i18n.js";
import type { ThemeMode } from "../lib/theme.js";
import { PageHeading, Panel } from "../components/common.js";
import { ModelManager } from "../components/ModelManager.js";
import { SkillManager } from "../components/SkillManager.js";
import "./UserSettingsPage.css";

interface Props {
  copy: Copy;
  onChanged: () => void;
  localeMode: LocaleMode;
  themeMode: ThemeMode;
  onLocaleChange: (value: string) => void;
  onThemeChange: (value: ThemeMode) => void;
  stickyQuestion: boolean;
  onStickyQuestionChange: (value: boolean) => void;
}

/** 用户个人设置：偏好、模型与个人技能分区呈现，不影响系统全局配置。 */
export function UserSettingsPage({
  copy,
  onChanged,
  localeMode,
  themeMode,
  onLocaleChange,
  onThemeChange,
  stickyQuestion,
  onStickyQuestionChange,
}: Props) {
  // 输入框的「管理模型」入口会带 ?tab=model 跳过来，直接落在对应分区。
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const defaultTab = requestedTab === "model" || requestedTab === "skills" ? requestedTab : "preferences";
  return (
    <div className="user-settings-page">
      <PageHeading title={copy.userSettingsTitle} description={copy.userSettingsDescription} />
      <Tabs
        className="settings-tabs"
        defaultActiveKey={defaultTab}
        items={[
          {
            key: "preferences",
            label: copy.userSettingsTabPreferences,
            children: (
              <Panel title={copy.userPreferencesTitle}>
                <div className="user-preferences-field">
                  <span className="user-preferences-label">{copy.languageLabel}</span>
                  <Segmented
                    value={localeMode}
                    onChange={(value) => onLocaleChange(value as LocaleMode)}
                    options={[
                      { value: "system", label: copy.languageSystem },
                      { value: "en", label: "English" },
                      { value: "zh-CN", label: "简体中文" },
                    ]}
                  />
                </div>
                <div className="user-preferences-field">
                  <span className="user-preferences-label">{copy.themeLabel}</span>
                  <Segmented
                    value={themeMode}
                    onChange={(value) => onThemeChange(value as ThemeMode)}
                    options={[
                      { value: "system", label: copy.themeSystem },
                      { value: "light", label: copy.themeLight },
                      { value: "dark", label: copy.themeDark },
                    ]}
                  />
                </div>
                <div className="user-preferences-field">
                  <span className="user-preferences-label">{copy.userPrefStickyQuestion}</span>
                  <div className="user-preferences-control">
                    <Switch
                      checked={stickyQuestion}
                      onChange={onStickyQuestionChange}
                      aria-label={copy.userPrefStickyQuestion}
                    />
                    <Typography.Text type="secondary">{copy.userPrefStickyQuestionHint}</Typography.Text>
                  </div>
                </div>
              </Panel>
            ),
          },
          {
            key: "model",
            label: copy.userSettingsTabModel,
            children: <ModelManager copy={copy} scope="user" onChanged={onChanged} />,
          },
          {
            key: "skills",
            label: copy.userSettingsTabSkills,
            children: <SkillManager copy={copy} scope="personal" />,
          },
        ]}
      />
    </div>
  );
}
