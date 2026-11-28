/**
 * 判断用户是否在说「继续」（没有给出新的具体任务对象）。
 *
 * 匹配的是「继续 / 请继续 / 继续未完成的任务 / 接着做 / continue where you left off」这类
 * 只要求接着上一次做的指令；带具体对象的「继续分析这张图」「继续改 login.ts」不算，
 * 因为用户已经明确说了要做什么，不需要额外注入「最近未完成任务」的提示。
 */

const chineseFillers = /吧|呢|啊|呀|一下|请|麻烦|继续|接着|做|执行|完成|处理|跑|干|上次|刚才|之前|前面|未完成|没完成|没做完|中断|剩下|这个|那个|这件事|该|本|任务|工作|事情|的|了|先|再|[，。！？、,.!?\s]/g;

export function isContinuationRequest(raw: string): boolean {
  const text = raw.trim();
  if (!text || text.length > 60) return false;

  if (/^(?:please\s+)?(?:continue|go\s+on|carry\s+on|keep\s+going|resume)(?:\s+(?:please|the\s+(?:task|work)|where\s+(?:you|we)\s+left\s+off|from\s+where\s+(?:you|we)\s+left\s+off|with\s+(?:it|the\s+task)))?[.!?\s]*$/i.test(text)) {
    return true;
  }

  if (!/继续|接着/.test(text)) return false;
  return text.replace(chineseFillers, "") === "";
}
