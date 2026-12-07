import type { FastifyRequest } from "fastify";
import { headerValue } from "./http/respond.js";

/**
 * 知识问答的失败次数限制：防止离线穷举 3 个答案。
 *
 * 按来源 IP 计数，另设全局冷却：即使攻击者伪造代理头轮换来源，
 * 全局失败次数仍会触发节流。计数保存在进程内存，重启即清零；
 * 对自托管部署而言，重启清空不影响其阻断在线穷举的作用。
 */

interface Bucket {
  failures: number;
  firstAt: number;
  blockedUntil: number;
}

export interface KbaThrottle {
  allowed: boolean;
  retryAfterSeconds?: number;
}

export const kbaAttemptDefaults = {
  /** 同一来源在窗口内允许的失败次数。 */
  maxAttempts: 5,
  /** 计数窗口：15 分钟。 */
  windowMs: 15 * 60 * 1000,
  /** 触发限制后的冷却：15 分钟。 */
  blockMs: 15 * 60 * 1000,
  /** 所有来源合计的失败上限，防止伪造来源轮换。 */
  globalMaxAttempts: 30,
  /** 全局冷却：1 分钟。 */
  globalBlockMs: 60 * 1000,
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
  private globalBlockedUntil = 0;

  constructor(
    private readonly options: typeof kbaAttemptDefaults = kbaAttemptDefaults,
    private readonly now: () => number = Date.now,
  ) {}

  /** 提交前检查；返回 false 时不应对答案做任何校验，避免泄露信息。 */
  check(key: string): KbaThrottle {
    const now = this.now();
    this.prune(now);
    if (this.globalBlockedUntil > now) {
      return { allowed: false, retryAfterSeconds: this.secondsUntil(this.globalBlockedUntil, now) };
    }
    if (this.globalBlockedUntil !== 0) {
      this.globalBlockedUntil = 0;
      this.globalFailures = 0;
      this.globalFirstAt = 0;
    }
    const bucket = this.byKey.get(key);
    if (bucket && bucket.blockedUntil > now) {
      return { allowed: false, retryAfterSeconds: this.secondsUntil(bucket.blockedUntil, now) };
    }
    // 冷却已结束：清空该来源的失败记录，给一轮全新的尝试机会。
    if (bucket && bucket.blockedUntil !== 0) {
      bucket.failures = 0;
      bucket.firstAt = now;
      bucket.blockedUntil = 0;
      this.byKey.set(key, bucket);
    }
    return { allowed: true };
  }

  /** 答错后记录；达到上限时开始冷却。 */
  recordFailure(key: string): void {
    const now = this.now();
    this.prune(now);
    const bucket = this.byKey.get(key) ?? { failures: 0, firstAt: now, blockedUntil: 0 };
    if (now - bucket.firstAt > this.options.windowMs) {
      bucket.failures = 0;
      bucket.firstAt = now;
    }
    bucket.failures += 1;
    if (bucket.failures >= this.options.maxAttempts) {
      bucket.blockedUntil = now + this.options.blockMs;
    }
    this.byKey.set(key, bucket);

    if (this.globalFirstAt === 0 || now - this.globalFirstAt > this.options.windowMs) {
      this.globalFirstAt = now;
      this.globalFailures = 0;
    }
    this.globalFailures += 1;
    if (this.globalFailures >= this.options.globalMaxAttempts) {
      this.globalBlockedUntil = now + this.options.globalBlockMs;
    }
  }

  /** 答对后清除该来源的失败记录；全局计数保留以继续限制扫描。 */
  recordSuccess(key: string): void {
    this.byKey.delete(key);
  }

  /** 仅用于测试与管理展示：剩余可失败次数。 */
  remaining(key: string): number {
    const bucket = this.byKey.get(key);
    return bucket ? Math.max(0, this.options.maxAttempts - bucket.failures) : this.options.maxAttempts;
  }

  private secondsUntil(until: number, now: number): number {
    return Math.max(1, Math.ceil((until - now) / 1000));
  }

  /** 有界清理：长时间不访问的桶不应无限增长。 */
  private prune(now: number): void {
    if (this.byKey.size < 1_000) return;
    for (const [key, bucket] of this.byKey) {
      if (bucket.blockedUntil <= now && now - bucket.firstAt > this.options.windowMs) this.byKey.delete(key);
    }
  }
}
