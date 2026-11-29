/**
 * Git ref 名称校验：允许 Unicode（含中文）分支名，同时挡住 Git 不允许或易被利用的形式。
 * 工具参数 schema 与运行时校验共用同一规则，避免「工具放行了但执行层拒绝」。
 */

/** 分支名长度上限：schema、运行时校验与 Git 操作使用同一个常量。 */
export const maxBranchNameLength = 200;

/** 首字符不能是 - / . / 控制字符 / Git 禁用字符；其余字符允许字母、数字、Unicode 与 . _ / - */
export const branchNamePatternSource =
  `^[A-Za-z0-9\\u0080-\\uFFFF][A-Za-z0-9\\u0080-\\uFFFF._/-]{0,${maxBranchNameLength - 1}}$`;

const branchNamePattern = new RegExp(branchNamePatternSource);

/** 校验本地/远端分支名；逐段套用 Git check-ref-format 的分段规则。 */
export function isValidBranchName(name: string, maxLength = maxBranchNameLength): boolean {
  if (name.length > maxLength || !branchNamePattern.test(name)) return false;
  if (name.includes("..") || name.includes("//") || name.includes("@{")) return false;
  if (name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  if (name === "@") return false;
  // Git 逐段拒绝：段不能以 . 开头，也不能以 . 或 .lock 结尾。
  return name.split("/").every((segment) =>
    segment.length > 0 && !segment.startsWith(".") && !segment.endsWith(".") && !segment.endsWith(".lock"));
}
