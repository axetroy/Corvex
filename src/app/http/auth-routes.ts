import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { currentUser } from "../auth/context.js";
import { kbaQuestionCount } from "../../kba-constants.js";
import type { KbaService } from "../kba-service.js";
import { kbaClientKey, KbaAttemptGuard } from "../kba-attempt-guard.js";
import { UserDisabledError, type GitLabOAuthService } from "../auth/service.js";
import type { AppStore } from "../../store.js";
import {
  oauthStateCookieName,
  readCookie,
  sessionCookieName,
  sessionMaxAgeSeconds,
} from "./auth.js";
import { clearKbaCookie, createKbaChallenge, createKbaToken, isKbaVerified, setKbaCookie, verifyKbaChallenge } from "./kba.js";
import { readJsonObject, sendJson, sendText } from "./respond.js";

interface AuthRoutesContext {
  oauth: GitLabOAuthService;
  store: AppStore;
  kba: KbaService;
  /** Cookie 是否必须带 Secure；由 OAuth 回调地址推断。 */
  secureCookie: () => boolean;
  /** 服务端主密钥，用于知识问答凭证签名。 */
  secret: () => string;
  /** 失败次数限制；不传则创建进程内默认实例。 */
  attempts?: KbaAttemptGuard;
}

/** 注册 GitLab OAuth 登录、回调、登出与当前用户接口。 */
/** 抽题窗口：每分钟最多 12 次，足够正常使用「换一组题」，但无法枚举 50 题题库。 */
const drawWindowMs = 60_000;
const maxDrawsPerWindow = 12;

interface DrawBucket { count: number; resetAt: number }

/** 按来源限制抽题频率；与答题失败计数分开，正常换题不会消耗失败额度。 */
function checkDrawQuota(buckets: Map<string, DrawBucket>, key: string, now: number): { allowed: boolean; retryAfterSeconds?: number } {
  const entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    // 有界清理：长期运行且来源很多时只清过期桶，不遍历全表。
    if (buckets.size > 1_000) {
      for (const [bucketKey, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(bucketKey);
      }
    }
    buckets.set(key, { count: 1, resetAt: now + drawWindowMs });
    return { allowed: true };
  }
  if (entry.count >= maxDrawsPerWindow) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  entry.count += 1;
  return { allowed: true };
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AuthRoutesContext): void {
  const attempts = ctx.attempts ?? new KbaAttemptGuard();
  // 每个 Server 实例独立；测试里新建 app 即得到干净的配额。
  const drawBuckets = new Map<string, DrawBucket>();
  app.get("/auth/gitlab", async (_request, reply) => {
    if (!ctx.oauth.configured) {
      sendText(reply, 503, "GitLab OAuth is not configured\n");
      return;
    }
    const state = randomBytes(24).toString("base64url");
    const secureCookie = ctx.secureCookie();
    reply.header(
      "set-cookie",
      `${oauthStateCookieName}=${encodeURIComponent(state)}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secureCookie ? "; Secure" : ""}`,
    );
    reply.code(302).header("location", ctx.oauth.authorizationUrl(state));
  });

  app.get("/auth/gitlab/callback", async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const code = typeof query.code === "string" ? query.code : "";
    const state = typeof query.state === "string" ? query.state : "";
    const expected = readCookie(request.headers.cookie, oauthStateCookieName);
    const secureCookie = ctx.secureCookie();
    reply.header(
      "set-cookie",
      `${oauthStateCookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secureCookie ? "; Secure" : ""}`,
    );
    const stateOk = state && expected && state.length === expected.length &&
      timingSafeEqual(Buffer.from(state), Buffer.from(expected));
    if (!stateOk) {
      sendText(reply, 400, "invalid OAuth state\n");
      return;
    }
    try {
      const { sessionId } = await ctx.oauth.complete(code);
      const cookieName = sessionCookieName(secureCookie);
      reply.header(
        "set-cookie",
        `${cookieName}=${encodeURIComponent(sessionId)}; Path=/; Max-Age=${sessionMaxAgeSeconds}; HttpOnly; SameSite=Lax${secureCookie ? "; Secure" : ""}`,
      );
      reply.code(302).header("location", "/ops#/conversations");
    } catch (error) {
      if (error instanceof UserDisabledError) {
        sendText(reply, 403, "This account has been disabled. Contact an administrator.\n");
        return;
      }
      console.error("GitLab OAuth callback failed", { error: String(error) });
      sendText(reply, 502, "GitLab login failed\n");
    }
  });

  app.post("/auth/logout", async (request, reply) => {
    const secureCookie = ctx.secureCookie();
    const cookieName = sessionCookieName(secureCookie);
    const sessionId = readCookie(request.headers.cookie, cookieName);
    if (sessionId) ctx.store.deleteUserSession(sessionId);
    reply.header(
      "set-cookie",
      `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secureCookie ? "; Secure" : ""}`,
    );
    sendJson(reply, 200, { loggedOut: true });
  });

  /** 前端路由守卫：附带知识问答门禁状态；始终 200。 */
  app.get("/api/auth/status", async (request, reply) => {
    const user = currentUser(request);
    const secureCookie = ctx.secureCookie();
    const kbaRequired = ctx.kba.required() && !isKbaVerified(
      request, ctx.secret(), ctx.kba.version(), secureCookie,
    );
    sendJson(reply, 200, {
      authenticated: Boolean(user),
      oauthConfigured: ctx.oauth.configured,
      setupRequired: !ctx.oauth.configured,
      kbaRequired,
    });
  });

  /** 公开抽题：服务端随机抽 3 道，只返回抽中的题与签名凭证；前端拿不到完整题库。 */
  app.get("/api/auth/kba/questions", async (request, reply) => {
    if (!ctx.kba.required()) {
      sendJson(reply, 404, { error: "knowledge verification is not enabled" });
      return;
    }
    // 抽题公开但必须限流：否则反复请求即可还原完整题库，违背「前端拿不到完整题库」。
    const quota = checkDrawQuota(drawBuckets, kbaClientKey(request), Date.now());
    if (!quota.allowed) {
      reply.header("retry-after", String(quota.retryAfterSeconds));
      sendJson(reply, 429, { error: "too many question draws", retryAfterSeconds: quota.retryAfterSeconds });
      return;
    }
    const picked = ctx.kba.sample();
    sendJson(reply, 200, {
      questions: picked,
      challenge: createKbaChallenge(ctx.secret(), ctx.kba.version(), picked.map((item) => item.id)),
    });
  });

  /** 提交 3 个答案；通过则写独立签名 Cookie，错误不透露是哪一题。 */
  app.post("/api/auth/kba/verify", async (request, reply) => {
    const secureCookie = ctx.secureCookie();
    if (!ctx.kba.required()) {
      clearKbaCookie(reply, secureCookie);
      sendJson(reply, 404, { error: "knowledge verification is not enabled" });
      return;
    }
    const body = readJsonObject(request, reply);
    if (!body) return;
    const answers = body.answers;
    if (!Array.isArray(answers) || answers.length !== kbaQuestionCount || answers.some((item) => typeof item !== "string")) {
      sendJson(reply, 400, { error: `exactly ${kbaQuestionCount} answers are required` });
      return;
    }
    const ids = verifyKbaChallenge(
      typeof body.challenge === "string" ? body.challenge : "",
      ctx.secret(),
      ctx.kba.version(),
    );
    if (!ids) {
      sendJson(reply, 400, { error: "invalid or expired question challenge" });
      return;
    }
    const key = kbaClientKey(request);
    const throttle = attempts.check(key);
    if (!throttle.allowed) {
      reply.header("retry-after", String(throttle.retryAfterSeconds));
      sendJson(reply, 429, {
        error: "too many failed attempts",
        retryAfterSeconds: throttle.retryAfterSeconds,
      });
      return;
    }
    if (!ctx.kba.verify(ids, answers as string[])) {
      attempts.recordFailure(key);
      sendJson(reply, 403, {
        error: "answers did not match",
        remaining: attempts.remaining(key),
      });
      return;
    }
    attempts.recordSuccess(key);
    setKbaCookie(reply, createKbaToken(ctx.secret(), ctx.kba.version()), secureCookie);
    sendJson(reply, 200, { verified: true });
  });

  app.get("/api/auth/me", async (request, reply) => {
    const user = currentUser(request);
    if (!user) {
      // 带上 setupRequired，让前端 401 处理器在未配置 OAuth 时去安装向导而不是登录页。
      sendJson(reply, 401, {
        error: "authentication required",
        setupRequired: !ctx.oauth.configured,
      });
      return;
    }
    sendJson(reply, 200, {
      id: user.id,
      gitlabUserId: user.gitlabUserId,
      username: user.username,
      name: user.name,
      avatarUrl: user.avatarUrl,
      isAdmin: user.isAdmin,
    });
  });
}
