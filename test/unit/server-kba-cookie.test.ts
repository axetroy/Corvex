// @ts-nocheck
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CorvexServer } from "../../src/app/server.js";
import { KbaService } from "../../src/app/kba-service.js";
import { AppStore } from "../../src/store.js";
import { createDefaultConfig, type CorvexConfig } from "../../src/config/config.js";

/**
 * 回归：gitlab_oauth_redirect_uri 是运行时设置，applyStored() 在 Server 启动后才
 * 写进 config。KBA 门禁若在构造时快照 secure 判定，就会用旧值读另一套 cookie 名，
 * 导致通过答题写入的凭证在后续请求里读不到而反复 403。
 */
describe("CorvexServer KBA secure cookie", () => {
  const storageRoots: string[] = [];
  let store: AppStore | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    store?.close();
    store = undefined;
    await Promise.all(storageRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it("accepts the __Host- prefixed KBA cookie when oauth redirect uri is set after construction", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const storageRoot = await mkdtemp(join(tmpdir(), "corvex-kba-cookie-"));
    storageRoots.push(storageRoot);
    store = await AppStore.open(":memory:");

    const answers = new Map([
      ["第一题", "alpha"],
      ["第二题", "bravo"],
      ["第三题", "charlie"],
      ["第四题", "delta"],
    ]);
    const kba = new KbaService(store, () => store!.getOrCreateSessionSecret());
    const saved = kba.save({
      enabled: true,
      questions: [...answers].map(([question, answer]) => ({ question, hint: `hint-${question}`, answer })),
    }, "test");
    expect(saved.ok).toBe(true);

    const config: CorvexConfig = createDefaultConfig();
    config.server.listen = "127.0.0.1:0";
    config.server.shutdownTimeout = 5000;
    config.storage.root = storageRoot;
    config.storage.database = ":memory:";
    // 构造时留空；稍后模拟 applyStored() 把 HTTPS 地址写入同一 config 对象。
    config.gitlab.oauthRedirectUri = "";

    const application = new CorvexServer(config, store, undefined);
    config.gitlab.oauthRedirectUri = "https://corvex.example.com/auth/gitlab/callback";

    const controller = new AbortController();
    const running = application.run(controller.signal);
    try {
      const deadline = Date.now() + 10_000;
      let port = 0;
      for (;;) {
        try {
          port = application.getListeningAddress().port;
          break;
        } catch (error) {
          if (Date.now() >= deadline) throw error;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      const base = `http://127.0.0.1:${port}`;

      const questionResponse = await fetch(`${base}/api/auth/kba/questions`);
      expect(questionResponse.status).toBe(200);
      const drawn = (await questionResponse.json()) as {
        questions: Array<{ id: string; question: string }>;
        challenge: string;
      };
      expect(drawn.questions).toHaveLength(3);

      const verifyResponse = await fetch(`${base}/api/auth/kba/verify`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({
          challenge: drawn.challenge,
          answers: drawn.questions.map((item) => answers.get(item.question)),
        }),
      });
      expect(verifyResponse.status).toBe(200);
      const setCookie = verifyResponse.headers.get("set-cookie") ?? "";
      // HTTPS 配置生效后应写 __Host- 前缀的 Cookie。
      expect(setCookie).toContain("__Host-corvex_kba=");

      const cookie = setCookie.split(";")[0]!;
      const opsResponse = await fetch(`${base}/api/ops/overview`, { headers: { cookie } });
      // 401 表示 KBA 门禁已通过（只剩 OAuth 登录拦截）；403 表示凭证没被读到——正是本回归要防止的。
      expect(opsResponse.status).toBe(401);
    } finally {
      controller.abort();
      await running;
    }
  }, 20_000);
});
