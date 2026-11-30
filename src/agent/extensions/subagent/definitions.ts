import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import YAML from "yaml";
import { builtinSubagents, type SubagentDefinition } from "./index.js";

/**
 * 仓库内子代理定义：`<worktree>/.corvex/agents/<name>.md`。
 * 仓库内容不可信，声明的 `allowed-tools` 只能缩小内置/管理员定义已有的工具集，
 * 绝不能引入新工具或扩大写权限。
 */
const definitionPattern = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const namePattern = /^[a-z][a-z0-9-]{0,63}$/;

/** 所有内置角色工具集的并集：仓库定义只能从这个集合里挑选。 */
export const allowedSubagentTools = new Set<string>(
  builtinSubagents.flatMap((definition) => definition.allowedTools),
);

export async function loadRepositorySubagents(workspacePath?: string): Promise<SubagentDefinition[]> {
  if (!workspacePath) return [];
  let names: string[];
  try {
    names = await readdir(join(workspacePath, ".corvex", "agents"));
  } catch {
    return [];
  }
  const definitions: SubagentDefinition[] = [];
  for (const filename of names) {
    if (!filename.endsWith(".md")) continue;
    const name = filename.slice(0, -3);
    if (!namePattern.test(name)) continue;
    let document: string;
    try {
      document = await readFile(join(workspacePath, ".corvex", "agents", filename), "utf8");
    } catch {
      continue;
    }
    const match = definitionPattern.exec(document.trim());
    if (!match) continue;
    let front: unknown;
    try {
      front = YAML.parse(match[1]);
    } catch {
      continue;
    }
    if (!front || typeof front !== "object" || Array.isArray(front)) continue;
    const header = front as Record<string, unknown>;
    const description = String(header.description ?? "").trim();
    if (!description || description.length > 500) continue;
    const declared = Array.isArray(header["allowed-tools"])
      ? header["allowed-tools"].filter((item): item is string => typeof item === "string")
      : typeof header["allowed-tools"] === "string"
        ? header["allowed-tools"].split(/[\s,]+/).filter(Boolean)
        : [];
    // 只取并集内的工具；空列表表示沿用基础定义的工具集而不是获得全部工具。
    const allowed = declared.filter((tool) => allowedSubagentTools.has(tool));
    const body = match[2].trim();
    const writable = header.writable === true &&
      builtinSubagents.some((item) => item.name === "writer") &&
      allowed.every((tool) => (builtinSubagents.find((item) => item.name === "writer")?.allowedTools ?? []).includes(tool));
    definitions.push({
      name,
      description,
      systemPrompt: (body || description).slice(0, 12_000),
      allowedTools: allowed.length > 0 ? allowed : [],
      ...(writable ? { writable: true } : {}),
    });
  }
  return definitions;
}
