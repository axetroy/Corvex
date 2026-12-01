/**
 * SDK 内置 LLM 重试的配置映射与提示文案。
 *
 * Pi SDK 自己负责重试循环（退避、取消、终止判定），本模块只把 Corvex 的运行时设置
 * 转换成 `SettingsManager` 的 retry 配置，并把 SDK 的 `auto_retry_start` 事件
 * 渲染成面向用户的上下文提示。
 */

/** 与 Pi SDK `SettingsManager` 的 retry 配置一致。 */
export interface SdkRetrySettings {
  enabled: boolean;
  maxRetries: number;
  baseDelayMs: number;
  maxAgentDelayMs: number;
}

export interface LlmRetrySettingsInput {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/** 把运行时设置映射为 SDK retry 配置；maxAttempts=0 表示关闭自动重试。 */
export function resolveSdkRetrySettings(input: LlmRetrySettingsInput): SdkRetrySettings {
  const maxRetries = clamp(input.maxAttempts, 3, 0, 10);
  return {
    enabled: maxRetries > 0,
    maxRetries,
    baseDelayMs: clamp(input.baseDelayMs, 1_000, 0, 600_000),
    maxAgentDelayMs: clamp(input.maxDelayMs, 30_000, 0, 600_000),
  };
}

/** 把 SDK 给出的错误文本压缩成简短原因。 */
export function summarizeRetryReason(errorMessage: string): string {
  const text = errorMessage.replace(/\s+/g, " ").trim();
  if (/\b429\b|rate.?limit|too many requests/i.test(text)) return "rate limited";
  if (/\b529\b|overloaded/i.test(text)) return "provider overloaded";
  if (/\b503\b|service unavailable/i.test(text)) return "service unavailable";
  if (/\b502\b|bad gateway/i.test(text)) return "bad gateway";
  if (/\b504\b|gateway timeout/i.test(text)) return "gateway timeout";
  if (/timeout|timed out/i.test(text)) return "request timed out";
  if (/ECONNRESET|socket hang up|connection reset/i.test(text)) return "connection reset";
  if (/fetch failed|network|ENETUNREACH|EAI_AGAIN|ECONNREFUSED/i.test(text)) return "network error";
  if (/\b5\d\d\b|server error/i.test(text)) return "server error";
  return text.slice(0, 120) || "transient error";
}

/** 面向用户的重试提示（持久化 context 通知，不计入模型上下文）。 */
export function buildLlmRetryNotice(
  language: "en" | "zh-CN",
  errorMessage: string,
  attempt: number,
  maxAttempts: number,
  delayMs: number,
): string {
  const seconds = Math.max(0, Math.round(delayMs / 1_000));
  const reason = summarizeRetryReason(errorMessage);
  return language === "zh-CN"
    ? `正在重试（第 ${attempt}/${maxAttempts} 次）：${reason}，${seconds} 秒后重试。`
    : `Retrying (attempt ${attempt}/${maxAttempts}): ${reason}; retrying in ${seconds}s.`;
}
