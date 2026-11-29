import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ResponseLanguage } from "../../../config/config.js";
import { normalizeConversationTitle, type TraceScope } from "../../../model.js";
import type { ModelRequest, TraceContext } from "../../pi-types.js";
import { getConversationTitleSystemPrompt } from "../../prompts.js";

export interface TitleRefineOptions {
  /** 只有首轮需要精炼；重试/递归调用不再触发。 */
  firstTurn: boolean;
  titleRequest: string;
  language: ResponseLanguage;
  workspacePath: string;
  signal: AbortSignal;
  trace?: TraceScope;
  generate: (
    request: ModelRequest,
    workspacePath: string,
    signal?: AbortSignal,
    trace?: TraceContext,
  ) => Promise<{ content: string }>;
  onTitle: (title: string) => void;
}

/**
 * 首轮完成后用 LLM 从用户消息精炼标题；失败时保留创建时的确定性标题。
 * 只把标题请求交给模型，不让它接触工具、历史或仓库内容。
 */
export async function refineConversationTitle(options: TitleRefineOptions): Promise<void> {
  try {
    const result = await options.generate(
      {
        taskType: "conversation",
        responseLanguage: options.language,
        systemPrompt: getConversationTitleSystemPrompt(options.language),
        userPrompt: options.titleRequest,
        noTools: true,
      },
      options.workspacePath,
      options.signal,
      options.trace ? {
        scope: options.trace,
        attempt: 1,
        taskType: "conversation",
      } as TraceContext : undefined,
    );
    const title = normalizeConversationTitle(result.content, options.language);
    if (title) options.onTitle(title);
  } catch (error) {
    console.warn("conversation title refinement failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 标题扩展：agent 循环结束时触发一次首轮标题精炼，结果由外层落库。
 * 递归的标题模型调用带 noTools，不会再注册此扩展，因此不会循环。
 */
export function createTitleExtension(options: TitleRefineOptions): (pi: ExtensionAPI) => void {
  let triggered = false;
  return (pi) => {
    pi.on("agent_end", () => {
      if (!options.firstTurn || triggered) return;
      triggered = true;
      void refineConversationTitle(options);
    });
  };
}
