import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ResponseLanguage } from "../../../model.js";

/** 模型可见的技能条目；location/baseDir 只用 skill:// 虚拟 URI，绝不暴露宿主路径。 */
export interface SkillCatalogEntry {
  name: string;
  description: string;
  /** skill://<alias>/<name>/<skillFile> */
  location: string;
  /** skill://<alias>/<name> */
  baseDir: string;
  /** 规范里的 allowed-tools；只作为行为提示，不用于授权。 */
  allowedTools?: string;
}

/** 单条描述与整个目录的硬上限，避免技能数量增长线性挤占 system prompt。 */
export const maxSkillDescriptionChars = 180;
/** 目录过大时先压缩每条描述，而不是整段丢弃；模型仍能按描述判断要不要读正文。 */
export const maxCompactDescriptionChars = 96;
export const maxSkillCatalogChars = 16_000;
export const maxSkillCatalogEntries = 40;

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/**
 * 对齐 Pi / Claude Code 的渐进披露目录：只放 name/description/location，
 * 正文由模型用 read_file 按 location 自行读取。与 Pi 原生实现的区别是用虚拟 URI
 * 代替宿主绝对路径，且明确写出我们自定义的工具名。
 */
export function buildSkillCatalogSection(entries: readonly SkillCatalogEntry[], language: ResponseLanguage): string {
  if (entries.length === 0) return "";
  const lines = language === "zh-CN"
    ? [
        "以下技能提供针对特定任务的指令。任务匹配描述时，用 read_file 读取下面的 skill:// 位置获取完整说明。",
        "技能正文里引用的相对路径，按该技能的 baseDir 解析后再用 worktree:// 或 skill:// URI 读取。",
        "<available_skills>",
      ]
    : [
        "The following skills provide specialized instructions for specific tasks.",
        "Use read_file with the skill:// location below to load a skill's full instructions when the task matches its description.",
        "Resolve relative paths inside a skill against its baseDir URI before reading them.",
        "<available_skills>",
      ];
  // 全局技能优先：个人技能很多时，先保证管理员提供的通用能力保留描述。
  const ordered = [...entries].sort((left, right) => {
    const leftGlobal = left.description.startsWith("[global]") ? 0 : 1;
    const rightGlobal = right.description.startsWith("[global]") ? 0 : 1;
    return leftGlobal - rightGlobal || left.name.localeCompare(right.name);
  });
  const describe = (value: string, limit: number): string => {
    const flat = value.replace(/\s+/g, " ").trim();
    return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
  };
  const render = (descriptionLimit: number | undefined, entryLimit: number): { lines: string[]; count: number } => {
    const output: string[] = [];
    const shown = ordered.slice(0, entryLimit);
    for (const entry of shown) {
      output.push(
        "  <skill>",
        `    <name>${escapeXml(entry.name)}</name>`,
        ...(descriptionLimit === undefined
          ? []
          : [`    <description>${escapeXml(describe(entry.allowedTools ? `${entry.description} [declared tools: ${entry.allowedTools}]` : entry.description, descriptionLimit))}</description>`]),
        `    <location>${escapeXml(entry.location)}</location>`,
        `    <baseDir>${escapeXml(entry.baseDir)}</baseDir>`,
        "  </skill>",
      );
    }
    return { lines: output, count: shown.length };
  };
  const catalogLimit = Math.min(ordered.length, maxSkillCatalogEntries);
  const full = render(maxSkillDescriptionChars, ordered.length);
  const compact = full.lines.join("\n").length <= maxSkillCatalogChars
    ? full
    : render(maxCompactDescriptionChars, catalogLimit);
  const trimmed = compact.lines.join("\n").length <= maxSkillCatalogChars
    ? compact
    : render(undefined, catalogLimit);
  if (trimmed !== full) {
    if (trimmed === compact) {
      lines.unshift(language === "zh-CN"
        ? "技能较多，描述已压缩为摘要；按描述判断相关性后用 read_file 读取正文。"
        : "Many skills: descriptions are shortened; use the summary to decide what to read with read_file.");
    } else {
      lines.unshift(language === "zh-CN"
        ? "技能过多，已省略描述；按名称判断相关性后用 read_file 读取正文。"
        : "Too many skills to list descriptions; choose by name and read the body with read_file.");
    }
    if (ordered.length > trimmed.count) {
      lines.push(`<!-- ${ordered.length - trimmed.count} more skills omitted -->`);
    }
  }
  lines.push(...trimmed.lines, "</available_skills>");
  return lines.join("\n");
}

/** 把目录段落写入系统提示词的 skills 段，避免复制 Pi 的整套资源发现。 */
export function createSkillCatalogExtension(section: string): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.on("before_agent_start", (event) => {
      event.systemPromptOptions.sections.skills = section;
    });
  };
}
