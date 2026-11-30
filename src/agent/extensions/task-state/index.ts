import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ResponseLanguage } from "../../../model.js";
import { redactSensitiveText } from "../../../redact.js";

/**
 * 任务态磁盘外置：把目标、计划、进度与工具证据写成一份有界的 Markdown 交接文档，
 * 供新 worker 或人工直接接手。SQLite 仍是权威来源，文件是可读投影，启动时可重建。
 */

export interface TaskStateSnapshot {
  conversationId: string;
  goal: readonly string[];
  plan: ReadonlyArray<{ text: string; status: string }>;
  progress: string;
  evidence: string;
  turns: number;
  status: "active" | "completed" | "stopped";
}

/** 交接文档硬上限，避免长任务把磁盘写爆。 */
export const maxTaskStateBytes = 32 * 1_024;

const clip = (value: string, limit: number): string => {
  const safe = redactSensitiveText(value);
  return safe.length > limit ? `${safe.slice(0, limit)}…` : safe;
};

/** 构造中英一致的交接文档；所有外部数据先脱敏再截断。 */
export function buildTaskStateMarkdown(snapshot: TaskStateSnapshot, language: ResponseLanguage): string {
  const goal = snapshot.goal.length > 0
    ? snapshot.goal.map((item, index) => `${index + 1}. ${clip(item, 300)}`).join("\n")
    : "(none)";
  const plan = snapshot.plan.length > 0
    ? snapshot.plan.map((step, index) => `${index + 1}. [${step.status}] ${clip(step.text, 200)}`).join("\n")
    : "(none)";
  const header = language === "zh-CN"
    ? [
        "# 任务交接状态",
        "",
        `会话：${snapshot.conversationId}`,
        `轮次：${snapshot.turns} · 状态：${snapshot.status}`,
        "",
        "## 完成条件",
        goal,
        "",
        "## 计划",
        plan,
        "",
        "## 最近进度",
        clip(snapshot.progress, 4_000) || "(none)",
        "",
        "## 工具证据（有界）",
        clip(snapshot.evidence, 8_000) || "(none)",
      ]
    : [
        "# Task handoff state",
        "",
        `Conversation: ${snapshot.conversationId}`,
        `Turns: ${snapshot.turns} · Status: ${snapshot.status}`,
        "",
        "## Acceptance criteria",
        goal,
        "",
        "## Plan",
        plan,
        "",
        "## Last progress",
        clip(snapshot.progress, 4_000) || "(none)",
        "",
        "## Tool evidence (bounded)",
        clip(snapshot.evidence, 8_000) || "(none)",
      ];
  const text = `${header.join("\n")}\n`;
  const bytes = Buffer.from(text, "utf8");
  return bytes.length <= maxTaskStateBytes
    ? text
    : `${bytes.subarray(0, maxTaskStateBytes - 32).toString("utf8")}\n\n[truncated]`;
}

/** 原子写入交接文档：临时文件 + rename，避免读者看到半截内容。 */
export async function writeTaskStateFile(
  storageRoot: string,
  conversationId: string,
  markdown: string,
): Promise<void> {
  if (!/^[0-9a-zA-Z_-]{1,120}$/.test(conversationId)) return;
  const dir = join(storageRoot, "task-state");
  await mkdir(dir, { recursive: true, mode: 0o750 });
  const target = join(dir, `${conversationId}.md`);
  const temp = join(dir, `${conversationId}.${process.pid}.tmp`);
  await writeFile(temp, markdown, { mode: 0o600 });
  await rename(temp, target);
}

/** 读取已有交接文档；不存在或损坏时返回 undefined，调用方从 SQLite 重建。 */
export async function readTaskStateFile(storageRoot: string, conversationId: string): Promise<string | undefined> {
  if (!/^[0-9a-zA-Z_-]{1,120}$/.test(conversationId)) return undefined;
  try {
    const text = await readFile(join(storageRoot, "task-state", `${conversationId}.md`), "utf8");
    return text.length <= maxTaskStateBytes * 2 ? text : undefined;
  } catch {
    return undefined;
  }
}

export interface TaskStateExtensionOptions {
  language: ResponseLanguage;
  snapshot: () => TaskStateSnapshot | undefined;
  write: (markdown: string) => Promise<void>;
}

/** 每轮结束时刷新磁盘交接文档；快照缺失时静默跳过，不影响轮次结果。 */
export function createTaskStateExtension(options: TaskStateExtensionOptions): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.on("agent_end", async () => {
      const snapshot = options.snapshot();
      if (!snapshot) return;
      try {
        await options.write(buildTaskStateMarkdown(snapshot, options.language));
      } catch (error) {
        console.warn("task state handoff write failed", {
          conversationId: snapshot.conversationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  };
}
