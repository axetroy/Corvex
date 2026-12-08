import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { AppStore } from "../store.js";
import { errorMessage } from "../errors.js";

/**
 * 知识问答门禁（Knowledge-based Authentication）：管理员维护题库，访客每次
 * 在 GitLab OAuth 之前由服务端随机抽 3 题作答，答对才放行。
 *
 * 答案是共享知识而非个人密码，但仍只以服务端密钥 HMAC 落库，接口不回显；
 * 每次保存轮换 version，使旧的抽题凭证与通过凭证立即失效。
 */

import { kbaQuestionCount, maxKbaQuestions, minKbaQuestions } from "../kba-constants.js";

export { kbaQuestionCount, maxKbaQuestions, minKbaQuestions };
/** 题目、提示与答案的长度上限，避免把整段文本塞进配置。 */
const maxQuestionChars = 300;
const maxHintChars = 300;
const maxAnswerChars = 300;

export interface KbaQuestion {
  /** 稳定 ID：抽题凭证只引用 ID，前端拿不到其它题。 */
  id: string;
  question: string;
  /** 给访客看的提示，明文展示，帮助回忆答案。 */
  hint: string;
  /** 规范化答案的 HMAC-SHA256 十六进制串。 */
  answerHash: string;
}

export interface KbaPublicQuestion {
  id: string;
  question: string;
  hint: string;
}

export interface KbaConfigData {
  enabled: boolean;
  questions: KbaQuestion[];
  /** 配置版本；每次保存轮换，用于让旧凭证失效。 */
  version: string;
}

export interface KbaPublicConfig {
  enabled: boolean;
  /** 是否已完成可抽题配置（题库至少 3 题且每题有答案）。 */
  configured: boolean;
  /** 题库题目数。 */
  questionCount: number;
  /** 管理后端展示的完整题库（不含答案）。 */
  questions: KbaPublicQuestion[];
  updatedAt?: string;
  updatedBy?: string;
}

export type KbaSaveResult =
  | { ok: true; config: KbaPublicConfig }
  | { ok: false; error: string };

/** 答案比对规则：忽略大小写与首尾/连续空白，其余字符按原样精确匹配。 */
export function normalizeKbaAnswer(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export class KbaService {
  private data: KbaConfigData = { enabled: false, questions: [], version: "" };

  constructor(
    private readonly store: AppStore,
    private readonly secret: () => string,
  ) {}

  /** 启动时从 SQLite 载入配置；损坏时保持未启用，不阻断启动。 */
  applyStored(): void {
    const stored = this.store.getKbaConfig();
    if (!stored) return;
    try {
      const parsed = JSON.parse(stored.value) as unknown;
      this.data = this.normalize(parsed, undefined);
      console.info("applied stored knowledge authentication config", { questions: this.data.questions.length });
    } catch (error) {
      console.error("apply stored knowledge authentication config failed; keeping disabled", { error: errorMessage(error) });
    }
  }

  /** 当前是否需要访客答题：已启用且题库足够抽满一组。 */
  required(): boolean {
    return this.data.enabled && this.data.questions.length >= minKbaQuestions &&
      this.data.questions.every((item) => item.question && item.answerHash);
  }

  /** 当前配置版本；用于签名凭证，配置变更即失效。 */
  version(): string {
    return this.data.version;
  }

  /** 响应给管理端的配置：题目与提示可见，答案哈希绝不回显。 */
  read(): KbaPublicConfig {
    const stored = this.store.getKbaConfig();
    return {
      enabled: this.data.enabled,
      configured: this.required(),
      questionCount: this.data.questions.length,
      questions: this.data.questions.map((item) => ({
        id: item.id, question: item.question, hint: item.hint,
      })),
      ...(stored ? { updatedAt: stored.updatedAt, updatedBy: stored.updatedBy } : {}),
    };
  }

  /**
   * 服务端随机抽 kbaQuestionCount 道不重复的题；只返回抽中的题目与提示。
   * 抽中顺序即答案顺序，后续 verify 按 id 还原。
   */
  sample(): Array<{ id: string; question: string; hint: string }> {
    if (!this.required()) return [];
    const pool = [...this.data.questions];
    const picked: KbaQuestion[] = [];
    for (let index = 0; index < kbaQuestionCount; index += 1) {
      const position = randomInt(pool.length);
      picked.push(pool[position]!);
      pool.splice(position, 1);
    }
    return picked.map((item) => ({ id: item.id, question: item.question, hint: item.hint }));
  }

  /** 按抽题凭证中的题目 ID 校验答案；ID 不在当前题库或数量不符即失败。 */
  verify(ids: readonly string[], answers: readonly string[]): boolean {
    if (!this.required() || ids.length !== kbaQuestionCount || answers.length !== kbaQuestionCount) return false;
    const seen = new Set<string>();
    let ok = true;
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index]!;
      if (seen.has(id)) return false;
      seen.add(id);
      const question = this.data.questions.find((item) => item.id === id);
      if (!question || !question.answerHash) return false;
      const expected = Buffer.from(question.answerHash);
      const actual = Buffer.from(this.hash(typeof answers[index] === "string" ? answers[index]! : ""));
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) ok = false;
    }
    return ok;
  }

  private hash(answer: string): string {
    return createHmac("sha256", this.secret()).update(normalizeKbaAnswer(answer)).digest("hex");
  }

  /**
   * 管理员保存；空缺答案表示沿用原值（编辑界面不回显答案）。
   * 启用时题库至少 3 题且每题都要有答案。
   */
  save(input: unknown, actor: string): KbaSaveResult {
    try {
      const next = this.normalize(input, this.data);
      this.store.saveKbaConfig(JSON.stringify(next), actor);
      this.data = next;
      const config = this.read();
      console.info("knowledge authentication config updated", {
        actor, enabled: config.enabled, configured: config.configured, questions: config.questionCount,
      });
      return { ok: true, config };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /** 清除配置，立即关闭门禁并使所有凭证失效。 */
  reset(): KbaPublicConfig {
    this.store.clearKbaConfig();
    this.data = { enabled: false, questions: [], version: "" };
    return this.read();
  }

  /**
   * 把外部提交或已存配置规整为内部数据；答案转 HMAC，空缺沿用原值。
   *
   * `existing === undefined` 表示从 SQLite 恢复（`applyStored()`）：存下来的题目带
   * `answerHash` 而非明文答案，必须允许该字段并沿用已存 version。管理端提交走
   * `save()`，此时 `existing` 非 undefined，不接受 `answerHash`，避免绕过答案设置。
   */
  private normalize(value: unknown, existing: KbaConfigData | undefined): KbaConfigData {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("knowledge authentication config must be an object");
    }
    const input = value as Record<string, unknown>;
    const restoring = existing === undefined;
    const known = restoring
      ? new Set(["enabled", "questions", "version"])
      : new Set(["enabled", "questions"]);
    for (const key of Object.keys(input)) {
      if (!known.has(key)) throw new Error(`unknown knowledge authentication field "${key}"`);
    }
    if (typeof input.enabled !== "boolean") throw new Error("enabled must be a boolean");
    if (!Array.isArray(input.questions) || input.questions.length < minKbaQuestions || input.questions.length > maxKbaQuestions) {
      throw new Error(`between ${minKbaQuestions} and ${maxKbaQuestions} questions are required`);
    }
    const ids = new Set<string>();
    const questions: KbaQuestion[] = input.questions.map((raw, index) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error(`question ${index + 1} must be an object`);
      }
      const item = raw as Record<string, unknown>;
      const allowed = restoring
        ? ["id", "question", "hint", "answerHash"]
        : ["id", "question", "hint", "answer"];
      if ([...Object.keys(item)].some((key) => !allowed.includes(key))) {
        throw new Error(`question ${index + 1} has an unknown field`);
      }
      const question = typeof item.question === "string" ? item.question.trim() : "";
      if (!question || question.length > maxQuestionChars) {
        throw new Error(`question ${index + 1} must be between 1 and ${maxQuestionChars} characters`);
      }
      const hint = item.hint === undefined ? "" : typeof item.hint === "string" ? item.hint.trim() : (() => {
        throw new Error(`question ${index + 1} hint must be a string`);
      })();
      if (hint.length > maxHintChars) throw new Error(`question ${index + 1} hint is too long`);
      const answer = item.answer;
      if (answer !== undefined && typeof answer !== "string") {
        throw new Error(`question ${index + 1} answer must be a string`);
      }
      const trimmed = typeof answer === "string" ? answer.trim() : "";
      if (trimmed && trimmed.length > maxAnswerChars) throw new Error(`question ${index + 1} answer is too long`);

      // 存储恢复时 answerHash 必须是 HMAC-SHA256 十六进制串，拒绝被篡改的任意值。
      const storedHash = restoring && typeof item.answerHash === "string" && /^[0-9a-f]{64}$/.test(item.answerHash)
        ? item.answerHash
        : "";
      if (restoring && item.answerHash !== undefined && !storedHash) {
        throw new Error(`question ${index + 1} has an invalid answer hash`);
      }
      // 稳定 ID：沿用提交的原 ID（编辑），否则新建；重复 ID 直接拒绝。
      // 不能再按 index 回退：题库长度可变，删除中间题后新增的空题会错配到另一道题的哈希。
      const submittedId = typeof item.id === "string" && item.id ? item.id : "";
      if (submittedId && ids.has(submittedId)) {
        throw new Error(`question ${index + 1} has a duplicate id`);
      }
      const previous = submittedId ? existing?.questions.find((entry) => entry.id === submittedId) : undefined;
      const id = submittedId || randomUUID();
      ids.add(id);
      const answerHash = trimmed ? this.hash(trimmed) : previous?.answerHash ?? storedHash;
      return { id, question, hint, answerHash };
    });
    if (input.enabled && questions.some((item) => !item.answerHash)) {
      throw new Error("every question needs an answer before enabling knowledge authentication");
    }
    // 恢复时沿用原 version，让重启前的通过凭证继续有效；新配置才轮换。
    const version = restoring && typeof input.version === "string" && input.version ? input.version : randomUUID();
    return { enabled: input.enabled, questions, version };
  }
}
