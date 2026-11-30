/**
 * 复制文本到剪贴板。
 *
 * 运维台经常通过内网 HTTP 访问，这类页面不是安全上下文，`navigator.clipboard` 不存在；
 * 因此优先用 Clipboard API，失败或不可用时退回 textarea + execCommand，保证各处复制行为一致。
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 权限被拒或被浏览器拦下时继续走兜底。
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  try {
    area.select();
    if (!document.execCommand("copy")) throw new Error("copy rejected");
  } finally {
    document.body.removeChild(area);
  }
}
