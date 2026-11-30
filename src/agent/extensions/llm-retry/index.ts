import { setTimeout as delay } from "node:timers/promises";
import { errorMessage } from "../../../errors.js";
import { isTimeoutError } from "../../timeout.js";

/**
 * LLM 失败重试策略（扩展）。
 *
 * 扩展钩子无法拦截模型请求本身抛出的错误，因此真正的重试循环留在
 * `PiAgent.generate`；本模块把「哪些错误可重试、退避多久、如何提示」的策略
 * 完全隔离成纯函数，便于单测与复用。用户手动取消（signal.aborted）绝不重试。
 */

export interface LlmRetryConfig {
  /** 最多重试次数；0 表示关闭。 */
  maxAttempts: number;
  /** 初始退避（毫秒），之后按指数增长。 */
  baseDelayMs: number;
  /** 退避上限（毫秒）；0 表示不设上限。 */
  maxDelayMs: number;
}

export interface LlmRetryDecision {
  retry: boolean;
  /** 本次重试前等待的毫秒数；不重试时为 0。 */
  delayMs: number;
  /** 面向用户的简短原因；不重试时为空串。 */
  reason: string;
}

export type LlmRetryConfigInput = Partial<LlmRetryConfig>;

/** 可重试的 HTTP 状态码：限流、超时、网关与过载。 */
const retryableStatus = new Set([408, 425, 429, 500, 502, 503, 504, 529]);
/** 明确不可重试：上下文超窗、鉴权、参数错误、预算、内容策略等。 */
const nonRetryablePattern =
  /context length|context window|maximum context|reduce the length|too many tokens|invalid api key|incorrect api key|unauthorized|forbidden|authentication|permission denied|invalid_request|bad request|model not found|does not exist|content.?policy|content.?filter|budget_exhausted|insufficient_quota|invalid.?argument/i;
/** 可重试的瞬时错误文本。 */
const retryablePattern =
  /rate.?limit|too many requests|overloaded|temporarily unavailable|service unavailable|server error|internal server error|bad gateway|gateway timeout|timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|fetch failed|network error|socket hang up|connection (?:reset|closed|refused)/i;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/** 把运行时配置归一化成重试策略；缺省值与配置层默认保持一致。 */
export function resolveLlmRetryConfig(input: LlmRetryConfigInput = {}): Required<LlmRetryConfig> {
  return {
    maxAttempts: clamp(input.maxAttempts ?? 3, 0, 10),
    baseDelayMs: clamp(input.baseDelayMs ?? 1_000, 0, 600_000),
    maxDelayMs: clamp(input.maxDelayMs ?? 30_000, 0, 600_000),
  };
}

/** 沿 cause 链收集错误文本与常见状态字段，避免被 SDK 的包装层遮蔽。 */
function collectErrorInfo(error: unknown): { text: string; status?: number; retryAfterMs?: number } {
  let text = "";
  let status: number | undefined;
  let retryAfterMs: number | undefined;
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) text += ` ${current.message}`;
    else if (typeof current === "string") text += ` ${current}`;
    if (typeof current === "object" && current !== null) {
      const record = current as Record<string, unknown>;
      const candidate =
        (typeof record.status === "number" ? record.status : undefined) ??
        (typeof record.statusCode === "number" ? record.statusCode : undefined) ??
        (typeof record.code === "number" ? record.code : undefined) ??
        (record.response && typeof record.response === "object"
          ? (record.response as Record<string, unknown>).status
          : undefined);
      if (typeof candidate === "number" && status === undefined) status = candidate;
      // 尊重服务端 Retry-After（秒或 HTTP 日期），仅接受纯秒数形式。
      const headers = record.headers;
      const retryAfter =
        (headers && typeof headers === "object" ? (headers as Record<string, unknown>)["retry-after"] : undefined) ??
        record.retryAfter;
      if (retryAfterMs === undefined) {
        if (typeof retryAfter === "number" && retryAfter >= 0) retryAfterMs = retryAfter * 1_000;
        else if (typeof retryAfter === "string" && /^\d+$/.test(retryAfter.trim())) {
          retryAfterMs = Number(retryAfter.trim()) * 1_000;
        }
      }
      current = record.cause ?? record.error;
    } else break;
  }
  return { text: text.trim(), status, retryAfterMs };
}

function summarizeReason(info: { text: string; status?: number }): string {
  if (info.status === 429) return "rate limited (429)";
  if (info.status === 529) return "provider overloaded (529)";
  if (info.status === 503) return "service unavailable (503)";
  if (info.status === 502) return "bad gateway (502)";
  if (info.status === 504) return "gateway timeout (504)";
  if (info.status && retryableStatus.has(info.status)) return `server error (${info.status})`;
  if (/rate.?limit|too many requests/i.test(info.text)) return "rate limited";
  if (/overloaded/i.test(info.text)) return "provider overloaded";
  if (/timeout|timed out/i.test(info.text)) return "request timed out";
  if (/ECONNRESET|socket hang up|connection reset/i.test(info.text)) return "connection reset";
  if (/fetch failed|network|ENETUNREACH|EAI_AGAIN|ECONNREFUSED/i.test(info.text)) return "network error";
  return "transient error";
}

/** 判断一个模型错误是否值得重试（超时 / 限流 / 5xx / 网络）。 */
export function isRetryableModelError(error: unknown): boolean {
  if (isTimeoutError(error)) return true;
  const info = collectErrorInfo(error);
  if (info.status && retryableStatus.has(info.status)) return true;
  if (nonRetryablePattern.test(info.text)) return false;
  return retryablePattern.test(info.text);
}

/**
 * 计算一次重试决策。
 *
 * 仅当 `attempt < maxAttempts` 且错误可重试时返回 `retry: true`；退避优先采用
 * 服务端 `Retry-After`，否则按 `baseDelayMs * 2^attempt` 指数增长并加抖动，
 * 最后按 `maxDelayMs` 截断（0 表示不截断）。
 */
export function resolveLlmRetryDecision(
  error: unknown,
  attempt: number,
  config: Required<LlmRetryConfig>,
): LlmRetryDecision {
  if (config.maxAttempts <= 0 || attempt >= config.maxAttempts) {
    return { retry: false, delayMs: 0, reason: "" };
  }
  if (!isRetryableModelError(error)) return { retry: false, delayMs: 0, reason: "" };
  const info = collectErrorInfo(error);
  const reason = summarizeReason(info);
  let delayMs: number;
  if (info.retryAfterMs !== undefined) {
    delayMs = info.retryAfterMs;
  } else {
    const exponential = config.baseDelayMs * 2 ** attempt;
    const jitter = Math.round(Math.random() * Math.min(config.baseDelayMs, 1_000));
    delayMs = exponential + jitter;
  }
  if (config.maxDelayMs > 0) delayMs = Math.min(delayMs, config.maxDelayMs);
  return { retry: true, delayMs: Math.max(0, delayMs), reason };
}

/** 可被取消打断的等待：返回 true 表示完整睡过，false 表示期间被取消。 */
export async function abortableDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (ms <= 0) return true;
  try {
    await delay(ms, undefined, { signal });
    return true;
  } catch {
    return false;
  }
}

/** 供日志使用的简短错误文本。 */
export function summarizeError(error: unknown): string {
  return errorMessage(error).replace(/\s+/g, " ").slice(0, 200);
}

/**
 * 面向用户的重试提示（持久化 context 通知，不计入模型上下文）。
 * 形如「正在重试（第 1/3 次）：rate limited (429)，2 秒后重试」。
 */
export function buildLlmRetryNotice(
  language: "en" | "zh-CN",
  reason: string,
  attempt: number,
  maxAttempts: number,
  delayMs: number,
): string {
  const seconds = Math.max(0, Math.round(delayMs / 1_000));
  return language === "zh-CN"
    ? `正在重试（第 ${attempt}/${maxAttempts} 次）：${reason}，${seconds} 秒后重试。`
    : `Retrying (attempt ${attempt}/${maxAttempts}): ${reason}; retrying in ${seconds}s.`;
}