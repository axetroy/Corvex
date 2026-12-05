/**
 * 等待详情里出现刚发出的轮次的上限。
 *
 * 发送接口返回 turnId 后，详情轮询通常一秒内就能看到该轮；迟迟看不到说明回执丢了、
 * 轮次已被服务端清理或请求根本没落到 Runner。超过这个时间必须放行用户重发，
 * 否则会话会卡在「正在发送」状态：既发不出新消息，也停不掉一个并不存在的轮次。
 */
export const pendingReplyTimeoutMs = 90_000;

/** 刚发出、详情里还没出现的轮次；保留原文，超时后可以原样重试。 */
export interface PendingReply {
  turnId: string;
  /** 发出时间（毫秒时间戳）。 */
  since: number;
  /** 用户当时的输入，超时后原样重发。 */
  message: string;
}

/** 列出已经超时的会话 id；保持 Map 的插入顺序，便于按发送先后提示。 */
export function expiredPendingReplies(
  entries: ReadonlyMap<string, PendingReply> | Iterable<readonly [string, PendingReply]>,
  now: number,
  timeoutMs: number = pendingReplyTimeoutMs,
): string[] {
  const expired: string[] = [];
  for (const [conversationId, item] of entries) {
    if (now - item.since >= timeoutMs) expired.push(conversationId);
  }
  return expired;
}
