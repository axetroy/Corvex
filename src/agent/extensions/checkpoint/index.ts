import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * 轮内增量 checkpoint：长轮次每执行若干次工具就请求外层把当前 session entries
 * 落盘一次，硬崩溃时不必重做整轮。只发通知，不直接写 store（避免扩展依赖存储层）。
 */

export interface IncrementalCheckpointOptions {
  /** 每多少次工具调用触发一次落盘；默认 5。 */
  intervalTools?: number;
  /** 外层负责读取 sessionManager 并原子写入；必须幂等。 */
  onCheckpoint: () => void;
}

export function createIncrementalCheckpointExtension(options: IncrementalCheckpointOptions): (pi: ExtensionAPI) => void {
  const interval = Math.max(1, options.intervalTools ?? 5);
  let tools = 0;
  return (pi) => {
    pi.on("tool_execution_end", () => {
      tools += 1;
      if (tools % interval === 0) options.onCheckpoint();
    });
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant" && tools > 0) {
        options.onCheckpoint();
        tools = 0;
      }
    });
  };
}
