/**
 * 从 theme.css 的 CSS 变量读取颜色，供 antd 的 token 使用。
 *
 * antd 的主题 token 需要字面量颜色（会参与调色板计算），不能直接写 `var(--primary)`；
 * 这里在运行时读取变量，保证颜色只有 theme.css 一个来源，避免 TS 里再硬编码一份。
 */
export function readThemeColor(name: string, fallback: string): string {
  if (typeof window === "undefined" || typeof getComputedStyle !== "function") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}