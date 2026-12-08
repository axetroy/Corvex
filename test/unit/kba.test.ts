import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppStore } from "../../src/store.js";
import { KbaService, normalizeKbaAnswer, kbaQuestionCount } from "../../src/app/kba-service.js";
import { createKbaChallenge, createKbaToken, verifyKbaChallenge, verifyKbaToken } from "../../src/app/http/kba.js";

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

  /** 抽一组题并按题目文本取答案，题库随机顺序也能正确作答。 */
  function answerDrawn(drawn: Array<{ question: string }>): string[] {
    const byQuestion = new Map(questions.map((item) => [item.question, item.answer]));
    return drawn.map((item) => byQuestion.get(item.question) ?? "");
  }

  it("normalizes answers case-insensitively and collapses whitespace", () => {
    expect(normalizeKbaAnswer("  New   York ")).toBe("new york");
    expect(normalizeKbaAnswer("SHANGHAI")).toBe("shanghai");
  });

  it("requires at least 3 configured questions and never exposes answer hashes", async () => {
    await setup();
    expect(kba.required()).toBe(false);
    expect(kba.save({ enabled: true, questions: questions.slice(0, 2) }, "admin").ok).toBe(false);
    expect(kba.save({ enabled: true, questions: [] }, "admin").ok).toBe(false);

    const saved = kba.save({ enabled: true, questions }, "admin");
    expect(saved.ok).toBe(true);
    expect(kba.required()).toBe(true);
    expect(kbaQuestionCount).toBe(3);
    const read = kba.read();
    expect(read.questionCount).toBe(3);
    expect(read.questions).toHaveLength(3);
    expect(read.questions[0]).toEqual(expect.objectContaining({
      id: expect.any(String), question: questions[0]!.question, hint: questions[0]!.hint,
    }));
    expect(JSON.stringify(read)).not.toContain("answerHash");
    expect(JSON.stringify(read)).not.toContain("shanghai");
  });

  it("draws 3 distinct questions and verifies by id, not by displayed order", async () => {
    await setup();
    const bank = [
      ...questions,
      { question: "第四题", hint: "四", answer: "Four" },
      { question: "第五题", hint: "五", answer: "Five" },
    ];
    kba.save({ enabled: true, questions: bank }, "admin");
    expect(kba.read().questionCount).toBe(5);
    const drawn = kba.sample();
    expect(drawn).toHaveLength(3);
    expect(new Set(drawn.map((item) => item.id)).size).toBe(3);
    expect(drawn.every((item) => item.question && item.hint)).toBe(true);
    const byQuestion = new Map(bank.map((item) => [item.question, item.answer]));
    // 答案按抽中顺序给出即可通过。
    const answers = drawn.map((item) => byQuestion.get(item.question) ?? "");
    expect(kba.verify(drawn.map((item) => item.id), answers)).toBe(true);
    // 把抽中顺序的答案打乱则失败。
    expect(kba.verify(drawn.map((item) => item.id), [...answers].reverse())).toBe(false);
    expect(kba.verify(["missing-id", ...drawn.slice(1, 3).map((item) => item.id)], ["a", "b", "c"])).toBe(false);
  });

  it("verifies normalized answers and rotates version on save", async () => {
    await setup();
    kba.save({ enabled: true, questions }, "admin");
    const version = kba.version();
    const drawn = kba.sample();
    expect(kba.verify(drawn.map((item) => item.id), answerDrawn(drawn))).toBe(true);
    expect(kba.verify(drawn.map((item) => item.id), ["beijing", "move fast", "mimi"])).toBe(false);
    expect(kba.verify(drawn.slice(0, 2).map((item) => item.id), ["shanghai", "move fast"])).toBe(false);

    kba.save({ enabled: true, questions }, "admin");
    expect(kba.version()).not.toBe(version);
    const token = createKbaToken(secret(), version, Date.now());
    expect(verifyKbaToken(token, secret(), version)).toBe(true);
    expect(verifyKbaToken(token, secret(), kba.version())).toBe(false);
  });

  it("signs the drawn question ids and rejects forged/expired challenges", async () => {
    const ids = ["a", "b", "c"];
    const challenge = createKbaChallenge(secret(), "v1", ids);
    expect(verifyKbaChallenge(challenge, secret(), "v1")).toEqual(ids);
    expect(verifyKbaChallenge(challenge, "wrong-secret", "v1")).toBeUndefined();
    expect(verifyKbaChallenge(challenge, secret(), "v2")).toBeUndefined();
    expect(verifyKbaChallenge(
      createKbaChallenge(secret(), "v1", ids, Date.now() - 10 * 60 * 1000), secret(), "v1",
    )).toBeUndefined();
  });

  it("distinguishes tampered and expired verification cookies", () => {
    const token = createKbaToken(secret(), "v1", Date.now());
    expect(verifyKbaToken(token, "wrong-secret", "v1")).toBe(false);
    expect(verifyKbaToken(`${token}x`, secret(), "v1")).toBe(false);
    expect(verifyKbaToken(createKbaToken(secret(), "v1", Date.now() - 31 * 24 * 3600 * 1000), secret(), "v1")).toBe(false);
  });

  it("rejects enabling without all answers but keeps existing answers on blank edit", async () => {
    await setup();
    expect(kba.save({ enabled: true, questions: questions.map((item) => ({ ...item, answer: "" })) }, "admin").ok).toBe(false);
    const first = kba.save({ enabled: true, questions }, "admin");
    expect(first.ok).toBe(true);
    const previousIds = kba.read().questions.map((item) => item.id);
    const edited = kba.save({
      enabled: true,
      questions: questions.map((item, index) => ({
        id: previousIds[index], question: `${item.question}?`, hint: item.hint,
        answer: index === 0 ? "Beijing" : "",
      })),
    }, "admin");
    expect(edited.ok).toBe(true);
    const editedQuestions = kba.read().questions;
    const editedAnswers = new Map<string, string>([
      [editedQuestions[0]!.question, "Beijing"],
      [editedQuestions[1]!.question, questions[1]!.answer],
      [editedQuestions[2]!.question, questions[2]!.answer],
    ]);
    const drawn = kba.sample();
    const answers = drawn.map((item) => editedAnswers.get(item.question) ?? "");
    expect(kba.verify(drawn.map((item) => item.id), answers)).toBe(true);
    const ids = kba.read().questions.map((item) => item.id);
    expect(ids).toEqual(previousIds);
  });

  it("loads stored config on startup and reset disables the gate", async () => {
    await setup();
    kba.save({ enabled: true, questions }, "admin");
    const savedVersion = kba.version();
    // 必须用新实例模拟进程重启：旧实例内存里已有正确 data，applyStored 失败也会被掩盖。
    const restarted = new KbaService(store, secret);
    restarted.applyStored();
    expect(restarted.required()).toBe(true);
    expect(restarted.version()).toBe(savedVersion);
    expect(restarted.read().questions[0]?.question).toBe(questions[0]!.question);
    const drawn = restarted.sample();
    expect(restarted.verify(drawn.map((item) => item.id), answerDrawn(drawn))).toBe(true);
    restarted.reset();
    expect(restarted.required()).toBe(false);
    expect(store.getKbaConfig()).toBeUndefined();
  });
});
