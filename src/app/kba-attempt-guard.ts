import type { FastifyRequest } from "fastify";
import { headerValue } from "./http/respond.js";

/**
 * 知识问答的失败次数限制：防止穷举 3 个共享答案。
 *
 * - 单来源指数退避：反复触发锁定的来源，冷却时间 15min → 30min → 60min … 上限 24h。
 * - 全局高频模式：不再一刀切封锁所有人。当短时间内总失败数异常高（说明有人在
 *   轮换来源），只把每个来源的失败额度从 5 临时收紧到 2，持续 1 分钟；
 *   正常用户偶尔输错 1 次仍可继续尝试，误伤大幅降低。
 *
 * 计数保存在进程内存，重启即清零；对自托管部署而言足以阻断在线穷举。
 */

interface Bucket {
  failures: number;
  firstAt: number;
  lastAt: number;
  blockedUntil: number;
  /** 连续触发锁定的次数，用于指数退避。 */
  level: number;
}

export interface KbaThrottle {
  allowed: boolean;
  retryAfterSeconds?: number;
}

export const kbaAttemptDefaults = {
  /** 正常情况下同一来源在窗口内允许的失败次数。 */
  maxAttempts: 5,
  /** 全局高频模式下每个来源的失败额度。 */
  highRateMaxAttempts: 2,
  /** 计数窗口：15 分钟。 */
  windowMs: 15 * 60 * 1000,
  /** 首次触发锁定的冷却：15 分钟。 */
  baseBlockMs: 15 * 60 * 1000,
  /** 指数退避上限：24 小时。 */
  maxBlockMs: 24 * 60 * 60 * 1000,
  /** 15 分钟内总失败数达到此值即进入高频模式。 */
  globalMaxAttempts: 30,
  /** 高频模式持续时间：1 分钟。 */
  highRateDurationMs: 60 * 1000,
} as const;

/** 私有/回环地址：只有直连来自这些地址时才信任反向代理写入的来源头。 */
function isPrivatePeer(ip: string): boolean {
  if (!ip) return false;
  const value = ip.toLowerCase();
  if (value === "::1" || value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe80:")) return true;
  const ipv4 = value.startsWith("::ffff:") ? value.slice(7) : value;
  if (ipv4.startsWith("127.") || ipv4.startsWith("10.") || ipv4.startsWith("192.168.")) return true;
  const second = Number(ipv4.split(".")[1]);
  return ipv4.startsWith("172.") && Number.isInteger(second) && second >= 16 && second <= 31;
}

/** 来源键：直连是内网地址时优先信任 nginx 写入的 X-Real-IP，否则用 socket 地址。 */
export function kbaClientKey(request: FastifyRequest): string {
  const peer = request.ip || "";
  if (isPrivatePeer(peer)) {
    const real = headerValue(request.headers, "x-real-ip").trim();
    if (real) return real;
    const forwarded = headerValue(request.headers, "x-forwarded-for").split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return peer || "unknown";
}

export class KbaAttemptGuard {
  private readonly byKey = new Map<string, Bucket>();
  private globalFailures = 0;
  private globalFirstAt = 0;
  private highRateUntil = 0;

  constructor(
    private readonly options: typeof kbaAttemptDefaults = kbaAttemptDefaults,
    private readonly now: () => number = Date.now,
  ) {}

  /** 提交前检查；返回 false 时不应对答案做任何校验，避免泄露信息。 */
  check(key: string): KbaThrottle {
    const now = this.now();
    this.prune(now);
    this.refreshGlobal(now);
    const bucket = this.byKey.get(key);
    if (bucket && bucket.blockedUntil > now) {
      return { allowed: false, retryAfterSeconds: this.secondsUntil(bucket.blockedUntil, now) };
    }
    // 冷却已结束：重置失败计数；若静默时间超过当前退避时长，连等级一起衰减。
    if (bucket && bucket.blockedUntil !== 0) {
      bucket.failures = 0;
      bucket.blockedUntil = 0;
      const decayAfter = Math.max(this.options.windowMs, this.options.baseBlockMs * 2 ** bucket.level);
      if (now - bucket.lastAt > decayAfter) bucket.level = 0;
      this.byKey.set(key, bucket);
    }
    return { allowed: true };
  }

  /** 答错后记录；达到当前额度时按指数退避计算冷却。 */
  recordFailure(key: string): void {
    const now = this.now();
    this.prune(now);
    this.refreshGlobal(now);
    const bucket = this.byKey.get(key) ?? {
      failures: 0, firstAt: now, lastAt: now, blockedUntil: 0, level: 0,
    };
    if (now - bucket.firstAt > this.options.windowMs) {
      bucket.failures = 0;
      bucket.firstAt = now;
    }
    bucket.failures += 1;
    bucket.lastAt = now;
    if (bucket.failures >= this.maxAttempts()) {
      bucket.level += 1;
      bucket.blockedUntil = now + Math.min(
        this.options.baseBlockMs * 2 ** (bucket.level - 1),
        this.options.maxBlockMs,
      );
      bucket.failures = 0;
      bucket.firstAt = now;
    }
    this.byKey.set(key, bucket);

    this.globalFailures += 1;
    if (this.globalFailures >= this.options.globalMaxAttempts) {
      this.highRateUntil = now + this.options.highRateDurationMs;
    }
  }

  /** 答对后删除该来源记录：失败计数与退避等级都清零。 */
  recordSuccess(key: string): void {
    this.byKey.delete(key);
  }

  /** 当前该来源的剩余失败额度。 */
  remaining(key: string): number {
    const bucket = this.byKey.get(key);
    return Math.max(0, this.maxAttempts() - (bucket?.failures ?? 0));
  }

  /** 是否处于全局高频模式（仅收紧额度，不封锁）。 */
  highRateActive(): boolean {
    return this.highRateUntil > this.now();
  }

  /** 该来源连续触发锁定后的退避等级。 */
  level(key: string): number {
    return this.byKey.get(key)?.level ?? 0;
  }

  private maxAttempts(): number {
    return this.highRateActive() ? this.options.highRateMaxAttempts : this.options.maxAttempts;
  }

  private refreshGlobal(now: number): void {
    if (this.globalFirstAt === 0 || now - this.globalFirstAt > this.options.windowMs) {
      this.globalFirstAt = now;
      this.globalFailures = 0;
    }
    if (this.highRateUntil !== 0 && this.highRateUntil <= now) {
      this.highRateUntil = 0;
      this.globalFailures = 0;
      this.globalFirstAt = now;
    }
  }

  private secondsUntil(until: number, now: number): number {
    return Math.max(1, Math.ceil((until - now) / 1000));
  }

  /** 有界清理：长时间不访问的桶不应无限增长，也让退避等级自然衰减。 */
  private prune(now: number): void {
    if (this.byKey.size < 1_000) return;
    for (const [key, bucket] of this.byKey) {
      if (bucket.blockedUntil <= now && now - bucket.lastAt > this.options.windowMs) this.byKey.delete(key);
    }
  }
}
