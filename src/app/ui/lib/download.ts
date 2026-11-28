import type { Copy } from "./i18n.js";
import { handleUnauthorized } from "./api.js";

/**
 * 下载管理员导出的文件（Markdown Issue 等）：不经过 fetchJson（它会把响应解析成 JSON），
 * 而是取 Blob 后用临时 <a> 触发浏览器保存，并复用统一的鉴权失败处理。
 */
export async function downloadFile(
  path: string,
  filename: string,
  copy: Copy,
  accept = "application/json",
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: { accept },
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(copy.requestTimeoutTemplate.replace("{seconds}", "60"), { cause: error });
    }
    throw error;
  }
  if (response.status === 401) {
    handleUnauthorized(response, await response.clone().text());
    throw new Error(copy.authRequired);
  }
  if (!response.ok) {
    throw new Error(copy.requestFailedTemplate
      .replace("{status}", String(response.status))
      .replace("{message}", (await response.text()).trim() || response.statusText));
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const suggested = /filename="([^"]+)"/.exec(disposition)?.[1];
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = suggested ?? filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
