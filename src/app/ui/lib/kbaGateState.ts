/**
 * 知识问答答题页的派生状态。
 *
 * 抽成纯函数以便行为测试覆盖「换一组题后必须清空旧答案」——这是之前用源码
 * 字符串断言测不到、实际会白耗失败额度的缺陷。
 */

/** 题目 id + challenge 的签名；任一变化都意味着旧答案不再对应当前题目。 */
export function kbaQuestionSignature(questions: readonly { id: string }[], challenge: string): string {
  return `${challenge}|${questions.map((item) => item.id).join(",")}`;
}

/**
 * 签名变化时返回需要重置的派生状态；签名不变时返回 undefined，保留用户输入。
 * 只清空答案与错误提示，不清限流倒计时（那是服务端按 IP 的状态，换题不解除）。
 */
export function kbaResetOnSignatureChange(
  signature: string,
  previous: string,
  questionCount: number,
): { signature: string; answers: string[]; error: string } | undefined {
  if (signature === previous) return undefined;
  return { signature, answers: Array.from({ length: questionCount }, () => ""), error: "" };
}
