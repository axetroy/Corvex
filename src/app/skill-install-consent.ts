/**
 * 模型侧安装技能必须来自用户当前消息的明确指令。
 *
 * 间接提示词（网页、Issue、附件）不经过这里，因此不能凭空触发安装；
 * 模型自己在正文里说「我来装个技能」也不构成授权。
 */

const installPattern = /(?:安装|添加|载入|install|add)\s*(?:一个|这个|该|a\s+|an\s+|the\s+)?\s*(?:技能|skill|skills)/i;
const npxPattern = /npx\s+skills\s+add/i;

export function hasExplicitSkillInstallConsent(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  // 与 Git 写门禁一致：带否定/暂缓含义的说法不授权。
  if (/(?:不要|别|暂时不|不需要)\s*(?:安装|添加|install|add)/i.test(text)) return false;
  return installPattern.test(text) || npxPattern.test(text);
}
