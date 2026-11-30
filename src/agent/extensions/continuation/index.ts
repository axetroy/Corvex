import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ResponseLanguage } from "../../../model.js";

/**
 * 任务级续跑：单轮被预算/超时/验收打断后，若目标仍未达成，自动开下一轮继续。
 * 决策与提示词注入放在扩展里，轮次调度仍由 Runner 的 follow-up 队列负责。
 */

export type ContinuationTriggerKind = "budget_exhausted" | "timed_out" | "validation_failed" | "turn_end";

export interface ContinuationState {
  /** 可测试的验收条件；为空表示没有启用任务级续跑。 */
  criteria: readonly string[];
  /** 已经完成的续跑轮数（不含首轮）。 */
  rounds: number;
  maxRounds: number;
  totalOutputTokens: number;
  maxOutputTokens: number;
  status: "active" | "completed" | "stopped";
}

export interface ContinuationDecision {
  shouldContinue: boolean;
  /** 不再续跑的原因，供 UI 与日志使用。 */
  stopReason?: "goal_met" | "max_rounds" | "max_tokens" | "disabled" | "stopped";
}

/** 硬护栏判定：先看任务状态与预算，再看触发原因。 */
export function evaluateContinuation(
  state: ContinuationState,
  trigger: { kind: ContinuationTriggerKind; passed?: boolean },
): ContinuationDecision {
  if (state.status !== "active" || state.criteria.length === 0) {
    return { shouldContinue: false, stopReason: state.status === "stopped" ? "stopped" : "disabled" };
  }
  if (trigger.kind === "turn_end" && trigger.passed) {
    return { shouldContinue: false, stopReason: "goal_met" };
  }
  if (state.rounds >= state.maxRounds) {
    return { shouldContinue: false, stopReason: "max_rounds" };
  }
  if (state.maxOutputTokens > 0 && state.totalOutputTokens >= state.maxOutputTokens) {
    return { shouldContinue: false, stopReason: "max_tokens" };
  }
  return { shouldContinue: true };
}

export interface ContinuationPromptInput {
  criteria: readonly string[];
  round: number;
  lastProgress: string;
  trigger: ContinuationTriggerKind;
  language: ResponseLanguage;
}

/** 续跑上下文：只带目标、轮次与有界的进度摘要，不把上一轮全部轨迹塞进新会话。 */
export function buildContinuationPrompt(input: ContinuationPromptInput): string {
  const criteria = input.criteria
    .map((item, index) => `${index + 1}. ${item}`)
    .join("\n");
  const progress = input.lastProgress.slice(0, 1_500);
  const reason = input.trigger === "budget_exhausted"
    ? "预算耗尽"
    : input.trigger === "timed_out"
      ? "单轮超时"
      : input.trigger === "validation_failed"
        ? "独立验收未通过"
        : "上一轮已结束";
  return input.language === "zh-CN"
    ? [
        `<continuation round="${input.round}" reason="${reason}">`,
        "这是同一个长任务的自动续跑轮次。请从上次进度继续，不要从头重来，也不要切换到更早的话题。",
        "",
        "## 完成条件",
        criteria,
        "",
        "## 上次进度（有界摘要）",
        progress || "（无）",
        "",
        "逐条核对完成条件；未满足时继续推进，满足条件后明确说明。",
        "</continuation>",
      ].join("\n")
    : [
        `<continuation round="${input.round}" reason="${reason}">`,
        "This is an automatic continuation round for the same long task. Continue from the last progress; do not restart or switch to an older topic.",
        "",
        "## Acceptance criteria",
        criteria,
        "",
        "## Last progress (bounded summary)",
        progress || "(none)",
        "",
        "Check each criterion; keep working while any is unmet, and state clearly when all are met.",
        "</continuation>",
      ].join("\n");
}

export interface ContinuationExtensionOptions {
  prompt: string;
  onInjected?: () => void;
}

/** 把续跑上下文注入新轮的 system prompt；同一 id 的段落可被后续 handler 覆写。 */
export function createContinuationExtension(options: ContinuationExtensionOptions): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.on("before_agent_start", (event) => {
      event.systemPromptOptions.sections.continuation_context = options.prompt;
      options.onInjected?.();
    });
  };
}
