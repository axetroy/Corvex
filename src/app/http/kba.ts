import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { kbaQuestionCount } from "../../kba-constants.js";
import { readCookie } from "./auth.js";

/**
 * 知识问答通过凭证：独立签名 Cookie，不依赖 GitLab 会话。
 * 值形如 `<base64url payload>.<base64url hmac>`，payload 含过期时间与配置版本，
 * 管理员改动问题时 version 轮换，旧凭证立即失效。
 */

/** 有效期 30 天。 */
export const kbaMaxAgeSeconds = 30 * 24 * 60 * 60;

/** HTTPS 部署使用 __Host- 前缀防子域覆盖。 */
export function kbaCookieName(secure: boolean): string {
  return secure ? "__Host-corvex_kba" : "corvex_kba";
}

interface KbaPayload {
  v: 1;
  exp: number;
  ver: string;
}

interface KbaChallengePayload {
  v: 2;
  exp: number;
  ver: string;
  ids: string[];
}

/** 抽题凭证有效期：5 分钟，避免拿到一组题后无限期慢慢试。 */
export const kbaChallengeTtlSeconds = 5 * 60;

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function parseSigned(token: string, secret: string): Record<string, unknown> | undefined {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return undefined;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = sign(payload, secret);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/** 构造签名 Cookie 值。 */
export function createKbaToken(secret: string, version: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({
    v: 1,
    exp: Math.floor(now / 1000) + kbaMaxAgeSeconds,
    ver: version,
  } satisfies KbaPayload)).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

/** 校验 Cookie：签名、版本与过期时间都必须正确。 */
export function verifyKbaToken(token: string, secret: string, version: string, now = Date.now()): boolean {
  if (!token || !version) return false;
  const data = parseSigned(token, secret);
  if (!data) return false;
  if (data.v !== 1 || data.ver !== version) return false;
  return typeof data.exp === "number" && Number.isFinite(data.exp) && Math.floor(now / 1000) < data.exp;
}

/** 构造抽题凭证：只含题目 ID 与过期时间，不含题目正文或答案。 */
export function createKbaChallenge(secret: string, version: string, ids: readonly string[], now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({
    v: 2,
    exp: Math.floor(now / 1000) + kbaChallengeTtlSeconds,
    ver: version,
    ids: [...ids],
  } satisfies KbaChallengePayload)).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

/** 校验抽题凭证并返回题目 ID 列表；签名、版本、过期与形状任一不符即拒绝。 */
export function verifyKbaChallenge(token: string, secret: string, version: string, now = Date.now()): string[] | undefined {
  if (!token || !version) return undefined;
  const data = parseSigned(token, secret);
  if (!data || data.v !== 2 || data.ver !== version) return undefined;
  if (typeof data.exp !== "number" || !Number.isFinite(data.exp) || Math.floor(now / 1000) >= data.exp) return undefined;
  if (!Array.isArray(data.ids) || data.ids.length !== kbaQuestionCount || !data.ids.every((id) => typeof id === "string" && id)) {
    return undefined;
  }
  return data.ids as string[];
}

/** 从请求读取已通过的凭证。 */
export function isKbaVerified(
  request: FastifyRequest,
  secret: string,
  version: string,
  secure: boolean,
  now = Date.now(),
): boolean {
  return verifyKbaToken(readCookie(request.headers.cookie, kbaCookieName(secure)), secret, version, now);
}

/** 写入凭证 Cookie；与会话 Cookie 一致带 HttpOnly / SameSite=Lax。 */
export function setKbaCookie(reply: FastifyReply, token: string, secure: boolean): void {
  reply.header(
    "set-cookie",
    `${kbaCookieName(secure)}=${encodeURIComponent(token)}; Path=/; Max-Age=${kbaMaxAgeSeconds}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
  );
}

/** 清除凭证 Cookie。 */
export function clearKbaCookie(reply: FastifyReply, secure: boolean): void {
  reply.header(
    "set-cookie",
    `${kbaCookieName(secure)}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
  );
}
