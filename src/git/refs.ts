/**
 * Git ref 名称校验：与 `git check-ref-format --branch` 对齐，并额外排除 Windows 无法落盘的名字。
 *
 * Git 本身不限制字符集，中文/日文/韩文/emoji/符号都合法；这里只挡 Git 明确禁止的形式，
 * 以及 Windows 文件系统会拒绝的字符、结尾点号与保留设备名，避免「工具放行了但执行层拒绝」。
 * 工具参数 schema 与运行时校验共用同一规则。
 */

/** 分支名长度上限：schema、运行时校验与 Git 操作使用同一个常量。 */
export const maxBranchNameLength = 200;

/** Git 禁止的字符：控制字符、空格、~ ^ : ? * [ 与反斜杠。 */
const gitForbiddenSymbols = "~^:?*[\\";
/** Windows 文件名额外禁止的字符；Git 允许但 worktree 的 refs 目录无法创建。 */
const windowsForbiddenCharacters = /["<>|]/;

function hasForbiddenCharacter(name: string): boolean {
  for (const char of name) {
    const code = char.codePointAt(0)!;
    if (code <= 0x20 || code === 0x7f || gitForbiddenSymbols.includes(char)) return true;
  }
  return false;
}
/** Windows 保留设备名，带扩展名时也占用（CON、con.txt 等）。 */
const windowsReservedNames = [
  "CON", "PRN", "AUX", "NUL",
  ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
];
const reservedNamePattern = windowsReservedNames
  .map((name) => name.split("").map((char) => `[${char.toLowerCase()}${char.toUpperCase()}]`).join(""))
  .join("|");

function isWindowsReservedSegment(segment: string): boolean {
  const stem = segment.split(".")[0]!.toUpperCase();
  return windowsReservedNames.includes(stem);
}

/**
 * TypeBox schema 用的正则：用否定前瞻表达结构规则，字符集保持开放
 * （除 Git/Windows 明确禁止的字符外，任何 Unicode 字符都可出现）。
 */
const forbiddenSource = "\\u0000-\\u0020\\u007f~^:?*\\[\\\\\"<>|";
export const branchNamePatternSource =
  `^(?!-)(?!@$)(?!\\/)(?!.*\\/\\/)(?!.*\\.\\.)(?!.*@\\{)(?!.*[${forbiddenSource}])(?!.*\\/$)` +
  `(?!.*\\.lock(?:\\/|$))(?!.*\\.(?:\\/|$))(?!.*(?:^|\\/)\\.)` +
  `(?!.*(?:^|\\/)(?:${reservedNamePattern})(?:\\.[^\\/]*)?(?:\\/|$))` +
  `[\\s\\S]{1,${maxBranchNameLength}}$`;

/** 校验本地/远端分支名；规则与 git check-ref-format --branch 一致并兼容 Windows 文件名。 */
export function isValidBranchName(name: string, maxLength = maxBranchNameLength): boolean {
  if (!name || name.length > maxLength) return false;
  if (name === "@") return false;
  // --branch 会把以 - 开头的名字解析成选项，必须拒绝。
  if (name.startsWith("-")) return false;
  if (hasForbiddenCharacter(name) || windowsForbiddenCharacters.test(name)) return false;
  if (name.includes("..") || name.includes("@{")) return false;
  if (name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  const segments = name.split("/");
  return segments.every((segment) =>
    segment.length > 0 &&
    !segment.startsWith(".") &&
    !segment.endsWith(".") &&
    !segment.endsWith(".lock") &&
    !isWindowsReservedSegment(segment));
}
