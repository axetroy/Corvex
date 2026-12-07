import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";
import { KbaService, normalizeKbaAnswer, kbaQuestionCount } from "../../src/app/kba-service.js";
import { createKbaToken, verifyKbaToken } from "../../src/app/http/kba.js";

describe("knowledge-based authentication", () => {
  let directory = "";
  let store: AppStore;
  let kba: KbaService;
  const secret = () => "test-kba-secret";

  afterEach(async () => {
    if (store) {
      try { store.close(); } catch { /* 已关闭 */ }
    }
    store = undefined as unknown as AppStore;
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = "";
  });

  async function setup() {
    directory = await mkdtemp(join(tmpdir(), "corvex-kba-"));
    store = await AppStore.open(":memory:");
    kba = new KbaService(store, secret);
  }

  const questions = [
    { question: "公司最初在哪个城市成立？", hint: "这是一个沿海城市", answer: "  Shanghai  " },
    { question: "第一年的口号？", hint: "四个字", answer: "Move Fast" },
    { question: "创始人的宠物？", hint: "猫", answer: "Mimi" },
  ];

  it("normalizes answers case-insensitively and collapses whitespace", () => {
    expect(normalizeKbaAnswer("  New   York ")).toBe("new york");
    expect(normalizeKbaAnswer("SHANGHAI")).toBe("shanghai");
  });

  it("requires exactly 3 configured questions and never exposes answer hashes", async () => {
    await setup();
    expect(kba.required()).toBe(false);
    expect(kba.save({ enabled: true, questions: questions.slice(0, 2) }, "admin").ok).toBe(false);
    expect(kba.save({ enabled: true, questions: [] }, "admin").ok).toBe(false);

    const saved = kba.save({ enabled: true, questions }, "admin");
    expect(saved.ok).toBe(true);
    expect(kba.required()).toBe(true);
    expect(kbaQuestionCount).toBe(3);
    const read = kba.read();
    expect(read.questions).toHaveLength(3);
    expect(read.questions[0]).toEqual({ question: questions[0]!.question, hint: questions[0]!.hint });
    expect(JSON.stringify(read)).not.toContain("answerHash");
    expect(JSON.stringify(read)).not.toContain("shanghai");
  });

  it("verifies normalized answers and rotates version on save", async () => {
    await setup();
    kba.save({ enabled: true, questions }, "admin");
    const version = kba.version();
    expect(kba.verify(["shanghai", "move  fast", "MIMI"])).toBe(true);
    expect(kba.verify(["beijing", "move fast", "mimi"])).toBe(false);
    expect(kba.verify(["shanghai", "move fast"])).toBe(false);

    kba.save({ enabled: true, questions }, "admin");
    expect(kba.version()).not.toBe(version);
    const token = createKbaToken(secret(), version, Date.now());
    expect(verifyKbaToken(token, secret(), version)).toBe(true);
    expect(verifyKbaToken(token, secret(), kba.version())).toBe(false);
  });

  it("distinguishes tampered and expired tokens", () => {
    const token = createKbaToken(secret(), "v1", Date.now());
    expect(verifyKbaToken(token, "wrong-secret", "v1")).toBe(false);
    expect(verifyKbaToken(`${token}x`, secret(), "v1")).toBe(false);
    expect(verifyKbaToken(createKbaToken(secret(), "v1", Date.now() - 31 * 24 * 3600 * 1000), secret(), "v1")).toBe(false);
  });

  it("rejects enabling without all answers but keeps existing answers on blank edit", async () => {
    await setup();
    expect(kba.save({ enabled: true, questions: questions.map((item) => ({ ...item, answer: "" })) }, "admin").ok).toBe(false);
    expect(kba.save({ enabled: true, questions }, "admin").ok).toBe(true);
    const edited = kba.save({
      enabled: true,
      questions: questions.map((item, index) => ({ question: `${item.question}?`, hint: item.hint, answer: index === 0 ? "Beijing" : "" })),
    }, "admin");
    expect(edited.ok).toBe(true);
    expect(kba.verify(["beijing", "move fast", "mimi"])).toBe(true);
  });

  it("loads stored config on startup and reset disables the gate", async () => {
    await setup();
    kba.save({ enabled: true, questions }, "admin");
    kba.applyStored();
    expect(kba.required()).toBe(true);
    expect(kba.read().questions[0]?.question).toBe(questions[0]!.question);
    kba.reset();
    expect(kba.required()).toBe(false);
    expect(store.getKbaConfig()).toBeUndefined();
  });
});
