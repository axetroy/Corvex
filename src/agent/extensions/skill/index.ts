import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { RunCommandToolOptions } from "../execution/index.js";
import { createSkillCatalogExtension } from "./catalog.js";
import { createSkillCommandExtension, type SkillCommandCatalog } from "./command.js";
import { createSkillInstallExtension, type SkillInstallToolOptions } from "./install.js";

export { buildSkillCatalogSection, maxCompactDescriptionChars, maxSkillCatalogChars, maxSkillCatalogEntries, maxSkillDescriptionChars } from "./catalog.js";
export type { SkillCatalogEntry } from "./catalog.js";
export type { SkillCommandCatalog, SkillCommandToolOptions } from "./command.js";
export { toSkillInstallRequest } from "./install.js";
export type { SkillInstallRequest, SkillInstallToolOptions } from "./install.js";

export interface SkillExtensionOptions {
  /** 注入 system prompt 的技能目录段；空时不注册目录行为。 */
  catalogSection?: string;
  /** 个人技能安装能力；未提供时不注册 install_skill。 */
  install?: SkillInstallToolOptions;
  /** 技能命令执行能力；未提供时不注册 run_skill_command。 */
  command?: { options: RunCommandToolOptions; catalog: SkillCommandCatalog };
}

/**
 * 技能能力的统一扩展入口：渐进披露目录、个人技能安装与固定技能命令。
 * 三部分按需注册，共用同一份会话授权边界；对外只暴露一个 createSkillExtension。
 */
export function createSkillExtension(options: SkillExtensionOptions): (pi: ExtensionAPI) => void {
  return (pi) => {
    if (options.catalogSection) createSkillCatalogExtension(options.catalogSection)(pi);
    if (options.install) createSkillInstallExtension(options.install)(pi);
    if (options.command) {
      createSkillCommandExtension({
        ...options.command.options,
        catalog: options.command.catalog,
      })(pi);
    }
  };
}
