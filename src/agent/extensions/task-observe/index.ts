import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ConversationProgress, ConversationStreamContext, ResponseLanguage } from "../../../model.js";
import { getToolBudgetWarningPrompt } from "../../prompts.js";
import {
  checkToolCallBudget,
  observeTaskBudget,
  wrapUpNotice,
  type BudgetExhaustedReason,
  type TaskBudgetLimits,
  type TaskBudgetState,
} from "../../task-budget.js";
export interface TaskObserveOptions {
  taskBudget: TaskBudgetState;
  limits: TaskBudgetLimits;
  language: ResponseLanguage;
  startedAt: number;
  turnId?: string;
  /** 软提醒（换策略、收尾、工具输出预算）走同一 UI 通道。 */
  onNotice: (context: ConversationStreamContext) => void;
  /** 收尾与工具输出提醒用 steer 送给模型，不新建轮次。 */
  onSteer: (notice: string) => void;
  /** 进度快照；硬预算由外层决定终态与 abort 方式。 */
  onProgress: (progress: ConversationProgress) => void;
  onExhausted: (reason: BudgetExhaustedReason, value: number) => void;
  /** 工具结果字节软阈值；0 表示关闭。 */
  toolResultByteLimit?: number;
  toolBudgetWarningRatio?: number;
}

const notice = (id: string, text: string): ConversationStreamContext => ({ id, text });

/**
 * 长任务的事件观察者：工具循环提示、任务预算软/硬阈值、进度快照与工具输出字节提醒。
 * 状态对象由外层持有，便于与重试/generate 生命周期共享；硬熔断只回调，不在这里 abort。
 */
export function createTaskObserveExtension(options: TaskObserveOptions): (pi: ExtensionAPI) => void {
  let exhaustedSent = false;
  let warningSent = false;
  let toolResultBytes = 0;
  const progressId = `progress-${options.turnId ?? "turn"}`;

  return (pi) => {
    pi.on("tool_execution_end", (event) => {
      options.taskBudget.toolCalls += 1;

      const hardReason = checkToolCallBudget(options.taskBudget, options.limits).exhausted;
      if (hardReason && !exhaustedSent) {
        exhaustedSent = true;
        options.onExhausted(hardReason.reason, hardReason.value);
      }

      const limit = options.toolResultByteLimit ?? 0;
      if (limit > 0) {
        toolResultBytes += Buffer.byteLength(JSON.stringify(event.result) ?? "");
        if (!warningSent && toolResultBytes >= limit * (options.toolBudgetWarningRatio ?? 1)) {
          warningSent = true;
          options.onSteer(getToolBudgetWarningPrompt(options.language, toolResultBytes, limit));
        }
      }
    });

    pi.on("message_end", (event) => {
      if (event.message.role !== "assistant") return;
      const budget = observeTaskBudget(options.taskBudget, options.limits, event.message.usage.output);
      if (budget.exhausted) {
        if (!exhaustedSent) {
          exhaustedSent = true;
          options.onExhausted(budget.exhausted.reason, budget.exhausted.value);
        }
        return;
      }
      if (budget.wrapUp) {
        const hitRounds = (options.limits.maxRounds ?? 0) > 0 &&
          options.taskBudget.rounds >= options.limits.maxRounds!;
        const reason = hitRounds ? "rounds" : "tokens";
        const value = hitRounds ? options.taskBudget.rounds : options.taskBudget.outputTokens;
        const text = wrapUpNotice(options.language, reason, value);
        options.onSteer(text);
        options.onNotice(notice(`task-budget-${reason}`, text));
      }
      options.onProgress({
        id: progressId,
        round: options.taskBudget.rounds,
        toolCalls: options.taskBudget.toolCalls,
        outputTokens: options.taskBudget.outputTokens,
        elapsedMs: Math.max(0, Date.now() - options.startedAt),
        ...((options.limits.maxRounds ?? 0) > 0 ? { maxRounds: options.limits.maxRounds } : {}),
        ...((options.limits.maxOutputTokens ?? 0) > 0 ? { maxOutputTokens: options.limits.maxOutputTokens } : {}),
        ...((options.limits.hardMaxToolCalls ?? 0) > 0 ? { maxToolCalls: options.limits.hardMaxToolCalls } : {}),
      });
    });
  };
}
