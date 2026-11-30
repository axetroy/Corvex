/**
 * 工具循环检测扩展：模型对同一工具用相同参数反复调用，或同一工具连续失败时，
 * 通过 UI 通道提示换策略；命中硬阈值则由调用方中止本轮。
 *
 * 状态与参数缓存都封装在扩展内部，调用方只需提供语言与两个回调，便于单独测试。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ConversationStreamContext, ResponseLanguage } from "../../../model.js";

/** 连续相同签名达到该次数时提示。 */
export const consecutiveLoopThreshold = 4;
/** 同一签名在一段会话内累计达到该次数时提示（即使中间夹了别的工具）。 */
export const repeatedLoopThreshold = 8;
/** 同一工具连续失败达到该次数时提示。 */
export const failureLoopThreshold = 3;
/** 连续相同签名达到该次数时强制停止，即使已经软提醒过。 */
export const hardConsecutiveLoopThreshold = 6;
/** 同一工具连续失败达到该次数时强制停止。 */
export const hardFailureLoopThreshold = 5;

export interface ToolLoopState {
  /** 签名 → 累计次数。 */
  counts: Map<string, number>;
  /** 上一个签名与连续次数。 */
  lastSignature: string | undefined;
  consecutive: number;
  /** 连续失败的工具名与次数。 */
  lastFailureTool: string | undefined;
  consecutiveFailures: number;
  /** 已提示过的签名，避免刷屏。 */
  notified: Set<string>;
  /** 已经触发过硬停，避免对同一次熔断重复返回提示。 */
  hardStopped: boolean;
}

export function createToolLoopState(): ToolLoopState {
  return {
    counts: new Map(),
    lastSignature: undefined,
    consecutive: 0,
    lastFailureTool: undefined,
    consecutiveFailures: 0,
    notified: new Set(),
    hardStopped: false,
  };
}

/** 稳定序列化：键排序 + 有界截断，让同一组参数得到同一签名。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

export function toolSignature(name: string, args: unknown): string {
  const stable = stableStringify(args ?? {});
  const flat = stable.replace(/\s+/g, " ").slice(0, 400);
  return flat === "{}" ? name : `${name}:${flat}`;
}

export interface ToolLoopNotice {
  reason: "consecutive" | "repeated" | "failures";
  signature: string;
  count: number;
  /** 命中硬阈值：调用方应中止本轮，而不是只给模型换策略提示。 */
  hard: boolean;
}

/** 记录一次工具执行，返回需要提示的循环（同一签名只提示一次）。 */
export function recordToolCall(
  state: ToolLoopState,
  name: string,
  args: unknown,
  isError: boolean,
): ToolLoopNotice | undefined {
  const signature = toolSignature(name, args);
  if (signature === state.lastSignature) state.consecutive += 1;
  else {
    state.lastSignature = signature;
    state.consecutive = 1;
  }
  const count = (state.counts.get(signature) ?? 0) + 1;
  state.counts.set(signature, count);

  // 连续失败按工具名统计，不要求参数完全相同。
  if (isError) {
    if (name === state.lastFailureTool) state.consecutiveFailures += 1;
    else {
      state.lastFailureTool = name;
      state.consecutiveFailures = 1;
    }
  } else {
    state.lastFailureTool = undefined;
    state.consecutiveFailures = 0;
  }

  if (state.hardStopped) return undefined;
  if (isError && state.consecutiveFailures >= hardFailureLoopThreshold) {
    state.hardStopped = true;
    return { reason: "failures", signature: `failure:${name}`, count: state.consecutiveFailures, hard: true };
  }
  if (state.consecutive >= hardConsecutiveLoopThreshold) {
    state.hardStopped = true;
    return { reason: "consecutive", signature, count: state.consecutive, hard: true };
  }
  // 失败提示按工具名去重，不能用调用签名，否则换参数的连续失败会每次都提示。
  if (isError && state.consecutiveFailures >= failureLoopThreshold) {
    const failureSignature = `failure:${name}`;
    if (!state.notified.has(failureSignature)) {
      state.notified.add(failureSignature);
      return { reason: "failures", signature: failureSignature, count: state.consecutiveFailures, hard: false };
    }
  }
  if (state.notified.has(signature)) return undefined;
  if (state.consecutive >= consecutiveLoopThreshold) {
    state.notified.add(signature);
    return { reason: "consecutive", signature, count: state.consecutive, hard: false };
  }
  if (count >= repeatedLoopThreshold) {
    state.notified.add(signature);
    return { reason: "repeated", signature, count, hard: false };
  }
  return undefined;
}

/** 循环提示文案；签名里的工具名用于展示，参数部分不进入文案。 */
export function loopNoticeText(notice: ToolLoopNotice, language: ResponseLanguage): string {
  const tool = notice.signature.split(":")[0] ?? "tool";
  if (notice.reason === "failures") {
    return language === "zh-CN"
      ? `工具 ${tool} 已连续失败 ${notice.count} 次，请换一个方法或汇报卡点。`
      : `Tool ${tool} has failed ${notice.count} times in a row; change approach or report the blocker.`;
  }
  return language === "zh-CN"
    ? `你已用相同参数重复调用 ${tool} ${notice.count} 次，请换策略或向用户汇报进展，不要继续重复。`
    : `You have called ${tool} ${notice.count} times with the same arguments; change strategy or report progress instead of repeating.`;
}

export interface ToolLoopOptions {
  language: ResponseLanguage;
  /** 软提示走统一的 UI 通道。 */
  onNotice: (context: ConversationStreamContext) => void;
  /** 命中硬阈值：调用方据此中止本轮。 */
  onExhausted: (reason: "tool_calls", value: number) => void;
}

/** 创建自包含的循环检测扩展：状态与工具参数缓存都在内部维护。 */
export function createToolLoopExtension(options: ToolLoopOptions): (pi: ExtensionAPI) => void {
  const state = createToolLoopState();
  // SDK 的 tool_execution_end 不带 args，用 start 缓存的原始对象做稳定签名。
  const toolInputs = new Map<string, unknown>();

  return (pi) => {
    pi.on("tool_execution_start", (event) => {
      toolInputs.set(event.toolCallId, event.args);
    });
    pi.on("tool_execution_end", (event) => {
      const args = toolInputs.get(event.toolCallId) ?? null;
      toolInputs.delete(event.toolCallId);
      const loop = recordToolCall(state, event.toolName, args, event.isError);
      if (!loop) return;
      options.onNotice({
        id: `tool-loop-${loop.signature.slice(0, 60)}-${loop.count}`,
        text: loopNoticeText(loop, options.language),
      });
      if (loop.hard) options.onExhausted("tool_calls", loop.count);
    });
  };
}
