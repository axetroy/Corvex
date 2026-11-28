import type { Conversation, ConversationTurn } from "../model.js";

export interface TurnCheckpoint {
  sha: string;
  parentSha: string;
  paths: string[];
}

/**
 * 旧会话没有 per-turn ref：用该轮 pin 的分支快照作为检查点兜底，
 * 这类检查点没有未发布改动，因此变更路径为空。
 */
export function fallbackTurnCheckpoint(
  conversation: Pick<Conversation, "baseSha">,
  turn: Pick<ConversationTurn, "headSha">,
): TurnCheckpoint | undefined {
  if (!turn.headSha) return undefined;
  return {
    sha: turn.headSha,
    parentSha: conversation.baseSha || turn.headSha,
    paths: [],
  };
}
