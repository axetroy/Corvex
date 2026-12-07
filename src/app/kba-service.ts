import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AppStore } from "../store.js";
import { errorMessage } from "../errors.js";

/**
 * 知识问答门禁（Knowledge-based Authentication）：管理员设置 3 个问题与答案，
 * 访客在 GitLab OAuth 之前先答对才能访问站点。
 *
 * 答案是共享知识而非个人密码，但仍只以服务端密钥 HMAC 落库，接口不回显；
 * 每次保存轮换 version，使旧的通过凭证立即失效。
 */

/** 固定 3 题。 */
export const kbaQuestionCount = 3;
/** 题目、提示与答案的长度上限，避免把整段文本塞进配置。 */
const maxQuestionChars = 300;
const maxHintChars = 300;
const maxAnswerChars = 300;

interface KbaQuestion {
  question: string;
  /** 给访客看的提示，明文展示，帮助回忆答案。 */
  hint: string;
  /** 规范化答案的 HMAC-SHA256 十六进制串。 */
  answerHash: string;
}

export interface KbaPublicQuestion {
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
  /** 是否已完成 3 题配置（题目与答案齐全）。 */
  configured: boolean;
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
      console.info("applied stored knowledge authentication config");
    } catch (error) {
      console.error("apply stored knowledge authentication config failed; keeping disabled", { error: errorMessage(error) });
    }
  }

  /** 当前是否需要访客答题：已启用且 3 题齐全。 */
  required(): boolean {
    return this.data.enabled && this.data.questions.length === kbaQuestionCount &&
      this.data.questions.every((item) => item.question && item.answerHash);
  }

  /** 当前配置版本；用于签名凭证，配置变更即失效。 */
  version(): string {
    return this.data.version;
  }

  /** 响应给前端的配置：题目可见，答案哈希绝不回显。 */
  read(): KbaPublicConfig {
    const stored = this.store.getKbaConfig();
    return {
      enabled: this.data.enabled,
      configured: this.required(),
      questions: this.data.questions.map((item) => ({ question: item.question, hint: item.hint })),
      ...(stored ? { updatedAt: stored.updatedAt, updatedBy: stored.updatedBy } : {}),
    };
  }

  /** 校验并提交 3 个答案；错误时不透露是哪一题答错。 */
  verify(answers: readonly string[]): boolean {
    if (!this.required() || answers.length !== kbaQuestionCount) return false;
    const expected = this.data.questions.map((item) => item.answerHash);
    const actual = answers.map((answer) => this.hash(typeof answer === "string" ? answer : ""));
    let ok = true;
    for (let index = 0; index < expected.length; index += 1) {
      const left = Buffer.from(expected[index]!);
      const right = Buffer.from(actual[index]!);
      if (left.length !== right.length || !timingSafeEqual(left, right)) ok = false;
    }
    return ok;
  }

  private hash(answer: string): string {
    return createHmac("sha256", this.secret()).update(normalizeKbaAnswer(answer)).digest("hex");
  }

  /**
   * 管理员保存；空缺答案表示沿用原值（编辑界面不回显答案）。
   * 启用时必须 3 题均有题目与答案，否则拒绝。
   */
  save(input: unknown, actor: string): KbaSaveResult {
    try {
      const next = this.normalize(input, this.data);
      this.store.saveKbaConfig(JSON.stringify(next), actor);
      this.data = next;
      const config = this.read();
      console.info("knowledge authentication config updated", { actor, enabled: config.enabled, configured: config.configured });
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

  /** 把外部提交规整为内部配置；答案转 HMAC，空缺沿用 existing 对应题目的哈希。 */
  private normalize(value: unknown, existing: KbaConfigData | undefined): KbaConfigData {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("knowledge authentication config must be an object");
    }
    const input = value as Record<string, unknown>;
    const known = new Set(["enabled", "questions"]);
    for (const key of Object.keys(input)) {
      if (!known.has(key)) throw new Error(`unknown knowledge authentication field "${key}"`);
    }
    if (typeof input.enabled !== "boolean") throw new Error("enabled must be a boolean");
    if (!Array.isArray(input.questions) || input.questions.length !== kbaQuestionCount) {
      throw new Error(`exactly ${kbaQuestionCount} questions are required`);
    }
    const questions: KbaQuestion[] = input.questions.map((raw, index) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error(`question ${index + 1} must be an object`);
      }
      const item = raw as Record<string, unknown>;
      const fieldNames = new Set(Object.keys(item));
      if ([...fieldNames].some((key) => key !== "question" && key !== "hint" && key !== "answer")) {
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
      if (trimmed && trimmed.length > maxAnswerChars) {
        throw new Error(`question ${index + 1} answer is too long`);
      }
      // 空答案沿用原值；首次配置必须填写全部答案。
      const answerHash = trimmed
        ? this.hash(trimmed)
        : existing?.questions[index]?.answerHash ?? "";
      return { question, hint, answerHash };
    });
    if (input.enabled && questions.some((item) => !item.answerHash)) {
      throw new Error("every question needs an answer before enabling knowledge authentication");
    }
    return { enabled: input.enabled, questions, version: randomUUID() };
  }
}
