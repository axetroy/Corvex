import { Tabs } from "antd";
import type { Copy } from "../lib/i18n.js";
import { PageHeading } from "../components/common.js";
import { ModelManager } from "../components/ModelManager.js";
import { SkillManager } from "../components/SkillManager.js";
import "./UserSettingsPage.css";

interface Props {
  copy: Copy;
  onChanged: () => void;
}

/** 用户个人设置：模型与个人技能分区呈现，不影响系统全局配置。 */
export function UserSettingsPage({ copy, onChanged }: Props) {
  return (
    <div className="user-settings-page">
      <PageHeading title={copy.userSettingsTitle} description={copy.userSettingsDescription} />
      <Tabs
        className="settings-tabs"
        defaultActiveKey="model"
        items={[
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
