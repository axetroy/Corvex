import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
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

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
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
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return false;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = sign(payload, secret);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object") return false;
  const data = parsed as Record<string, unknown>;
  if (data.v !== 1 || data.ver !== version) return false;
  return typeof data.exp === "number" && Number.isFinite(data.exp) && Math.floor(now / 1000) < data.exp;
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
