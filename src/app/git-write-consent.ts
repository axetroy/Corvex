/**
 * 提交/推送必须来自用户当前消息的明确指令。
 *
 * 这里只判断"本轮用户消息是否明确要求提交或推送"，模型自己在正文里说"我来提交一下"
 * 不算授权；带否定/暂缓含义的说法也不算。轮末保存到本地会话 ref 是 Corvex 的持久化机制，
 * 不经过这个门禁，也不会推送到 GitLab。
 */

const negativePatterns = [
  /不要\s*(?:提交|推送|发布|push|commit|publish)/i,
  /别\s*(?:提交|推送|发布|push|commit|publish)/i,
  /先\s*(?:不|别)\s*(?:提交|推送|发布|push|commit|publish)/i,
  /暂时\s*不\s*(?:提交|推送|发布|push|commit|publish)/i,
  /不需要\s*(?:提交|推送|发布|push|commit|publish)/i,
  /待会(?:再|才)(?:提交|推送|发布|push|commit|publish)/i,
  /\b(?:do\s+not|don't|never|no)\s+(?:commit|push|publish)\b/i,
  /\bnot\s+(?:yet|now)\b/i,
];

const positivePattern = /(提交|推送|发布|推到|发到|上传到\s*gitlab|commit|push|publish|create\s+(?:an?\s+)?mr|merge\s+request)/i;
/** 询问概念或差异不算授权，避免「解释一下 git commit 和 push 的区别」解锁写权限。 */
const explanatoryPattern = /(?:什么是|解释|区别|原理|含义|what(?:\s+is|'s)?|explain|difference(?:\s+between)?|meaning\s+of)/i;

export function hasExplicitGitWriteConsent(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  if (negativePatterns.some((pattern) => pattern.test(text))) return false;
  if (explanatoryPattern.test(text) && !/(?:请|帮我|现在|立即)\s*(?:提交|推送|发布)/i.test(text)) return false;
  return positivePattern.test(text);
}
