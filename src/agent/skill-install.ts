/**
 * 把「npx skills add …」风格的自然语言转成 Corvex 自己的受控安装流程。
 * 原始字符串绝不会交给 shell；只提取来源与可选的 --skill 名称。
 */

import { parseGithubSource, fetchSourceArchive, type SkillSourceInput, type SkillSourceOptions } from "./skill-sources.js";
import type { SkillStore } from "./skill-store.js";

export interface ParsedSkillInstall {
  source: SkillSourceInput;
  /** --skill 指定的技能名；省略表示安装仓库里发现的第一个/全部技能。 */
  skill?: string;
}

/** 把 URL / owner/repo / repo@skill 映射到现有 SkillSourceInput。 */
export function classifySkillSource(value: string, gitlabOrigin = ""): SkillSourceInput {
  const trimmed = value.trim();
  const normalizedOrigin = gitlabOrigin.replace(/\/+$/, "").toLowerCase();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.hostname.toLowerCase() === "github.com") {
        const parsed = parseGithubSource(trimmed);
        return {
          channel: "github",
          value: `${parsed.owner}/${parsed.repo}`,
          ...(parsed.ref ? { ref: parsed.ref } : {}),
          ...(parsed.path ? { path: parsed.path } : {}),
        };
      }
      if (normalizedOrigin && url.origin.toLowerCase() === normalizedOrigin) {
        return { channel: "gitlab", value: trimmed };
      }
      return { channel: "url", value: trimmed };
    } catch {
      return { channel: "url", value: trimmed };
    }
  }
  // 非 URL：owner/repo 或 repo@skill 都按 GitHub 解析。
  const parsed = parseGithubSource(trimmed);
  return {
    channel: "github",
    value: `${parsed.owner}/${parsed.repo}`,
    ...(parsed.ref ? { ref: parsed.ref } : {}),
    ...(parsed.path ? { path: parsed.path } : {}),
  };
}

export interface InstallSkillResult {
  installed: string[];
  skipped: string[];
  errors: string[];
  /** 压缩包里发现的全部技能名，便于 --skill 拼错时告诉模型有哪些可选。 */
  available: string[];
}

/**
 * 下载 → 发现 → 校验 → 写盘，全程复用 SkillStore 的预览/导入链路（含锁与原子替换）。
 * 只安装 --skill 指定的那一个；未指定时安装预览发现的全部技能。
 */
export async function installSkillFromSource(
  store: SkillStore,
  input: ParsedSkillInstall,
  options: SkillSourceOptions = {},
): Promise<InstallSkillResult> {
  // 模型侧安装只接受可归属的仓库来源；任意 URL 必须走运维台带外确认的导入通道。
  if (input.source.channel === "url") {
    throw new Error("arbitrary URL skill sources are not allowed here; use the admin import flow or an owner/repo source");
  }
  const source = await fetchSourceArchive(input.source, options);
  const preview = await store.createImportPreview({
    archive: source.archive,
    source: input.source.channel,
    sourceValue: input.source.value,
    ...(source.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
    ...(source.commit ? { commit: source.commit } : {}),
    ...(source.path ? { path: source.path } : {}),
  });
  const available = preview.skills.map((skill) => skill.name);
  const wanted = input.skill?.toLowerCase();
  const selected = preview.skills
    .filter((skill) => !wanted || skill.name.toLowerCase() === wanted || skill.sourcePath.toLowerCase().includes(`/${wanted}/`))
    .map((skill) => skill.sourcePath);
  if (selected.length === 0) {
    await store.discardImportPreview(preview.token);
    return {
      installed: [], skipped: [], available,
      errors: [`skill "${input.skill}" was not found; available skills: ${available.join(", ") || "(none)"}`],
    };
  }
  const result = await store.importSkills({ token: preview.token, selected, overwrite: true, disableCommands: true });
  return {
    installed: result.created,
    skipped: result.skipped,
    errors: result.errors,
    available,
  };
}
