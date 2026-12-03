/** Agent 控制台支持的界面语言。 */
export type Locale = "en" | "zh-CN";
/** 语言偏好：跟随浏览器或使用明确选择的语言。 */
export type LocaleMode = "system" | Locale;

/** 把任意语言标记归一化为受支持的界面语言；不支持时返回 undefined。 */
function supportedLocale(value: string): Locale | undefined {
  const normalized = value.trim().replaceAll("_", "-").toLowerCase();
  if (normalized === "zh" || normalized.startsWith("zh-")) return "zh-CN";
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  return undefined;
}

/** 按浏览器语言顺序选择界面语言，全部不支持时回退英文。 */
export function resolveLocale(browserLanguages: readonly string[]): Locale {
  for (const language of browserLanguages) {
    const locale = supportedLocale(language);
    if (locale) return locale;
  }
  return "en";
}

/**
 * 解析语言偏好；旧版本只保存具体语言，迁移时把旧值当作用户手动选择，
 * 没有偏好时默认跟随系统。
 */
export function resolveLocaleMode(saved: string, legacy: string): LocaleMode {
  if (saved === "system") return "system";
  return supportedLocale(saved) ?? supportedLocale(legacy) ?? "system";
}

/** 用界面文案表安全查表，缺少条目时回退为原始键名。 */
export function translate(table: Record<string, string>, key: string): string {
  return table[key] ?? key;
}

/** Agent 控制台英文界面文案，按界面用途提供本地化字符串。 */
// 功能域文案子表：英文表定义在 i18n.en.ts，中文表定义在 i18n.zh.ts。
import { en as enTable } from "./i18n.en.js";
import { zhCN as zhCnTable } from "./i18n.zh.js";

/** Agent 控制台界面文案结构，中英文共用同一套键。 */
export type Copy = typeof en;

/** `Copy` 中可直接作为界面文案使用的键（排除嵌套的分组表）。 */
export type CopyTextKey = { [Key in keyof Copy]: Copy[Key] extends string ? Key : never }[keyof Copy];

/** Agent 控制台英文界面文案，由 i18n.en.ts 中定义。 */
export const en = enTable;

/** Agent 控制台简体中文界面文案，由 i18n.zh.ts 中定义。 */
export const zhCN: Copy = zhCnTable;