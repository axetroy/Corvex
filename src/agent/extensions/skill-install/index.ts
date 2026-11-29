import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../../../errors.js";
import { classifySkillSource, type InstallSkillResult } from "../../skill-install.js";

export interface SkillInstallRequest {
  /** 用户给出的来源：URL、owner/repo 或仓库地址。 */
  source: string;
  /** 用户明确指定的技能名；省略则安装来源里发现的技能。 */
  skill?: string;
}

export interface SkillInstallToolOptions {
  /** 安装到当前会话拥有者的个人技能根；模型不能传 userId 或目标路径。 */
  install: (request: SkillInstallRequest) => Promise<InstallSkillResult>;
  /** 用于把 GitLab URL 归类到 gitlab 通道。 */
  gitlabOrigin?: string;
}

/** 把结果包成工具消息；有错误时必须置 isError，否则 SDK 与轨迹会把失败记成「成功」。 */
function toolResult(result: InstallSkillResult | { installed: []; errors: string[] }) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
    details: {},
    ...(result.errors.length > 0 ? { isError: true as const } : {}),
  };
}

/**
 * 模型侧的技能安装入口。是否安装、来源是哪个、装哪个技能，全部由模型从用户原话里判断；
 * 服务端只做 URL/repo 结构归类与受控安装，不解析任何命令关键字、不执行 shell。
 */
export function createSkillInstallExtension(options: SkillInstallToolOptions): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.registerTool({
      name: "install_skill",
      label: "Install skill",
      executionMode: "sequential",
      description:
        "Install a skill into the signed-in user's personal skill directory. Decide from the user's request whether they want to install a skill; pass the source URL or owner/repo as `source` and, if the user names one, the skill name as `skill`. Never run installer commands in the shell — they execute in a temporary sandbox and the result is lost. Global skills are administrator-only and cannot be installed from here.",
      promptSnippet: "install_skill: install a personal skill from a URL or repository; source and skill are judged from the user's request.",
      parameters: Type.Object({
        source: Type.String({ minLength: 1, maxLength: 2_000 }),
        skill: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
      }),
      execute: async (_id, params) => {
        const source = params.source.trim();
        if (!source) return toolResult({ installed: [], errors: ["source is required"] });
        try {
          return toolResult(await options.install({
            source,
            ...(params.skill?.trim() ? { skill: params.skill.trim() } : {}),
          }));
        } catch (cause) {
          return toolResult({ installed: [], errors: [errorMessage(cause)] });
        }
      },
    });
  };
}

/** 把模型给出的来源归类到现有下载通道；这只是 URL 结构判断，不做语义解析。 */
export function toSkillInstallRequest(request: SkillInstallRequest, gitlabOrigin = ""): {
  source: import("../../skill-sources.js").SkillSourceInput;
  skill?: string;
} {
  return {
    source: classifySkillSource(request.source, gitlabOrigin),
    ...(request.skill ? { skill: request.skill } : {}),
  };
}
