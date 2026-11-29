/**
 * 任务级预算：单轮对话里模型请求次数 / 输出 token / 工具调用数达到软上限时，
 * 注入一次「必须收尾汇报」提示；达到硬上限时中止本轮并以独立终态收尾。
 *
 * 软约束不中止轮次；硬约束由调用方据此 abort 会话，避免长任务无限推进。
 */

export type BudgetExhaustedReason = "rounds" | "tokens" | "tool_calls";

export interface TaskBudgetState {
  rounds: number;
  outputTokens: number;
  toolCalls: number;
  wrapUpSent: boolean;
}

export interface TaskBudgetLimits {
  maxRounds?: number;
  maxOutputTokens?: number;
  hardMaxRounds?: number;
  hardMaxOutputTokens?: number;
  hardMaxToolCalls?: number;
}

export interface TaskBudgetResult {
  /** 是否应提示模型收尾（软阈值，同一轮只提示一次）。 */
  wrapUp: boolean;
  /** 命中硬阈值时给出原因与当前值。 */
  exhausted?: { reason: BudgetExhaustedReason; value: number };
}

/** 达到硬预算后抛出的错误；生成层会包装它，终态映射沿 cause 链识别。 */
export class BudgetExhaustedError extends Error {
  readonly reason: BudgetExhaustedReason;
  readonly value: number;

  constructor(reason: BudgetExhaustedReason, value: number, language: "en" | "zh-CN") {
    const label = reason === "rounds" ? "model calls"
      : reason === "tokens" ? "output tokens" : "tool calls";
    super(language === "zh-CN"
      ? `任务已达到硬上限（${reason === "rounds" ? "模型调用" : reason === "tokens" ? "输出 token" : "工具调用"} ${value} 次），本轮已停止。`
      : `Task reached its hard limit (${label}: ${value}); the turn has stopped.`);
    this.name = "BudgetExhaustedError";
    this.reason = reason;
    this.value = value;
  }
}

/** 沿 cause 链识别预算耗尽：生成层会把 SDK 错误再包一层。 */
export function isBudgetExhaustedError(value: unknown): value is BudgetExhaustedError {
  let current: unknown = value;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    if (current instanceof BudgetExhaustedError ||
      (current as Error & { budgetExhausted?: boolean }).budgetExhausted === true) return true;
    seen.add(current);
    current = current.cause;
  }
  return false;
}

export function createTaskBudgetState(): TaskBudgetState {
  return { rounds: 0, outputTokens: 0, toolCalls: 0, wrapUpSent: false };
}

/** 记录一次已完成的模型请求，软阈值提示收尾、硬阈值要求中止。 */
export function observeTaskBudget(
  state: TaskBudgetState,
  limits: TaskBudgetLimits,
  outputTokens: number,
): TaskBudgetResult {
  state.rounds += 1;
  state.outputTokens += Math.max(0, outputTokens);
  if (limits.hardMaxRounds !== undefined && limits.hardMaxRounds > 0 && state.rounds >= limits.hardMaxRounds) {
    return { wrapUp: false, exhausted: { reason: "rounds", value: state.rounds } };
  }
  if (limits.hardMaxOutputTokens !== undefined && limits.hardMaxOutputTokens > 0 &&
    state.outputTokens >= limits.hardMaxOutputTokens) {
    return { wrapUp: false, exhausted: { reason: "tokens", value: state.outputTokens } };
  }
  if (state.wrapUpSent) return { wrapUp: false };
  const roundsHit = limits.maxRounds !== undefined && limits.maxRounds > 0 && state.rounds >= limits.maxRounds;
  const tokensHit = limits.maxOutputTokens !== undefined && limits.maxOutputTokens > 0 &&
    state.outputTokens >= limits.maxOutputTokens;
  if (!roundsHit && !tokensHit) return { wrapUp: false };
  state.wrapUpSent = true;
  return { wrapUp: true };
}

/** 工具调用只在硬上限处熔断；软阈值只针对模型轮次与输出 token。 */
export function checkToolCallBudget(
  state: TaskBudgetState,
  limits: TaskBudgetLimits,
): TaskBudgetResult {
  if (limits.hardMaxToolCalls !== undefined && limits.hardMaxToolCalls > 0 &&
    state.toolCalls >= limits.hardMaxToolCalls) {
    return { wrapUp: false, exhausted: { reason: "tool_calls", value: state.toolCalls } };
  }
  return { wrapUp: false };
}

export function wrapUpNotice(language: "en" | "zh-CN", reason: "rounds" | "tokens", value: number): string {
  return language === "zh-CN"
    ? `本任务已进行 ${value} ${reason === "rounds" ? "轮模型调用" : "输出 token"}，达到预算上限。请立即停止新增操作，用已确认的结果给出最终汇报；未完成的事项如实说明。`
    : `This task has reached its budget (${value} ${reason === "rounds" ? "model calls" : "output tokens"}). Stop starting new work and give a final report from what is already confirmed; state clearly what remains unfinished.`;
}
