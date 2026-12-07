import type { FastifyInstance, FastifyRequest } from "fastify";
import { callAsyncHook, type CorvexHooks } from "../hooks.js";
import { currentUser, setCurrentUser } from "../auth/context.js";
import { headerValue, sendJson } from "./respond.js";

/** 控制台与运维 API 共用的会话 Cookie 名；HTTPS 部署使用 __Host- 前缀防子域覆盖。 */
export function sessionCookieName(secure: boolean): string {
  return secure ? "__Host-corvex_session" : "corvex_session";
}
/** OAuth CSRF state Cookie 名。 */
export const oauthStateCookieName = "corvex_oauth_state";
/** 会话有效期：7 天。 */
export const sessionMaxAgeSeconds = 7 * 24 * 60 * 60;

export interface OperationsAuthContext {
  hooks: CorvexHooks;
  oauthConfigured: () => boolean;
  /** 是否已启用知识问答且当前请求尚未通过；通过前拒绝全部运维接口。 */
  kbaRequired: (request: FastifyRequest) => boolean;
  /** 知识问答提交路径；自身不受门禁拦截，但仍需同源校验。 */
  kbaVerifyPath: string;
}

/** 需要登录的路径前缀；健康检查与 OAuth 回调保持公开。 */
function requiresOperationsAuth(pathname: string): boolean {
  // 构建产物是公开静态资源，安装页与控制台都从 /ops/assets 加载它们。
  if (pathname.startsWith("/ops/assets/")) return false;
  return pathname === "/ops" || pathname.startsWith("/ops/") || pathname.startsWith("/api/ops/");
}

/** 状态变更方法；这些请求额外做 Origin 校验，作为 SameSite 之外的 CSRF 兜底。 */
const stateChangingMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** 同源判定：Origin 的 host 必须等于请求 Host，缺失 Origin 放行（同源表单/CLI）。 */
function sameOriginRequest(request: FastifyRequest): boolean {
  const origin = headerValue(request.headers, "origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function requestPathname(url: string | undefined): string {
  try {
    return new URL(url ?? "/", "http://localhost").pathname;
  } catch {
    return "/";
  }
}

/** 读取请求 Cookie；重复的 Cookie 名取第一个。值可能是攻击者可控的，解码失败按空值处理。 */
export function readCookie(header: string | undefined, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // 畸形百分号编码不应让整个请求 500。
      return "";
    }
  }
  return "";
}

/** 安装基于 GitLab OAuth 会话的控制台认证钩子。 */
export function attachOperationsAuth(app: FastifyInstance, ctx: OperationsAuthContext): void {
  app.addHook("onRequest", async (request, reply) => {
    const pathname = requestPathname(request.raw.url);
    // 知识问答提交是公开入口，但属于写操作，同样做同源校验。
    if (stateChangingMethods.has(request.method) && pathname === ctx.kbaVerifyPath && !sameOriginRequest(request)) {
      sendJson(reply, 403, { error: "cross-origin request rejected" });
      return reply;
    }
    // 写操作先做同源校验：跨站请求即使带了会话 Cookie 也拒绝。
    if (stateChangingMethods.has(request.method) && pathname.startsWith("/api/ops/") && !sameOriginRequest(request)) {
      sendJson(reply, 403, { error: "cross-origin request rejected" });
      return reply;
    }
    // 知识问答在 OAuth 之前：未通过时运维接口一律拒绝，页面由前端守卫跳到问答页。
    // /ops 的 HTML 本身不含数据，必须放行，否则前端无法加载问答页面。
    if (pathname.startsWith("/api/ops/") && ctx.kbaRequired(request)) {
      sendJson(reply, 403, { error: "knowledge verification required", kbaRequired: true });
      return reply;
    }
    const resolved = await callAsyncHook(ctx.hooks.authResolveUser, request);
    if (resolved) setCurrentUser(request, resolved);
    if (!requiresOperationsAuth(pathname)) return;
    const user = currentUser(request);
    if (!user && !ctx.oauthConfigured()) {
      if (pathname.startsWith("/api/ops/")) {
        sendJson(reply, 401, { error: "setup required", setupRequired: true });
        return reply;
      }
      // 页面交给前端：控制台会按 hash 路由跳到 #/setup。
      return;
    }
    if (user) return;
    if (pathname.startsWith("/api/ops/")) {
      sendJson(reply, 401, { error: "authentication required" });
      return reply;
    }
    reply.code(302).header("location", "/auth/gitlab").send();
    return reply;
  });
}
