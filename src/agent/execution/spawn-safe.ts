import { spawn } from "node:child_process";

/** 尽力而为地 spawn 一个辅助进程（taskkill / docker rm 等）：不捕获输出，忽略启动失败，避免未处理的 'error' 事件 crash 主进程。 */
export function spawnBestEffort(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): void {
  try {
    const child = spawn(command, args, { shell: false, stdio: "ignore", env });
    child.on("error", () => {
      // 辅助进程启动失败（如二进制不存在）不应影响主进程。
    });
  } catch {
    // spawn 本身同步抛出时同样忽略。
  }
}
