import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** 验收条件最多 8 条、每条最多 300 字符，避免把小窗口模型的上下文吃光。 */
export const maxGoalCriteria = 8;
export const maxGoalCriterionCharacters = 300;

export interface GoalStore {
  get(conversationId: string): string[];
  save(conversationId: string, criteria: readonly string[]): void;
}

export interface GoalExtensionOptions {
  conversationId?: string;
  store?: GoalStore;
}

/**
 * 注册 record_goal 工具：把可测试的完成条件写入会话级存储。
 * 轮末由全新上下文的验收器按这些条件核对，模型自称完成不算数。
 */
export function createGoalExtension(options: GoalExtensionOptions = {}): (pi: ExtensionAPI) => void {
  const { conversationId, store } = options;
  const persist = Boolean(conversationId && store);
  return (pi) => {
    pi.registerTool({
      name: "record_goal",
      label: "Record acceptance criteria",
      executionMode: "parallel",
      description:
        "Record testable acceptance criteria for the current task before you start. " +
        `Provide 1-${maxGoalCriteria} short, concrete, checkable statements (at most ${maxGoalCriterionCharacters} chars each). ` +
        "An independent validator with a fresh context checks them at the end of the turn; it cannot see your reasoning, only evidence. " +
        "Do not claim completion while any criterion is unmet. Call again to rewrite the whole list.",
      promptSnippet: "record_goal: Record testable acceptance criteria before multi-step work.",
      parameters: Type.Object({
        criteria: Type.Array(Type.String({ minLength: 1, maxLength: maxGoalCriterionCharacters }), {
          minItems: 1,
          maxItems: maxGoalCriteria,
        }),
      }),
      execute: async (_toolCallId, params) => {
        const criteria = params.criteria
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, maxGoalCriteria);
        if (persist) store!.save(conversationId!, criteria);
        const text = `Acceptance criteria recorded:\n${criteria.map((item, index) => `${index + 1}. ${item}`).join("\n")}`;
        return { content: [{ type: "text", text }], details: {} };
      },
    });
  };
}
