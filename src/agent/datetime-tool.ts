import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface DateTimeToolOptions {
  /** 便于测试注入固定时间；生产直接用系统时钟。 */
  now?: () => Date;
}

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/**
 * 当前日期/时间必须以服务端时钟为准：模型不能从训练数据猜"今天"，
 * 也不能从文件名、Issue 时间等间接线索推断。工具无参数，避免模型插值。
 */
export function createDateTimeExtension(options: DateTimeToolOptions = {}): (pi: ExtensionAPI) => void {
  const now = options.now ?? (() => new Date());
  return (pi) => {
    pi.registerTool({
      name: "get_current_datetime",
      label: "Get current date and time",
      executionMode: "parallel",
      description:
        "Return the authoritative current date and time from the server, in UTC. Call this whenever you need today's date, the current time, or to resolve relative dates such as 'tomorrow' or 'next Monday'. Never guess the current date from training data or from timestamps in files or issues.",
      promptSnippet: "get_current_datetime: authoritative server date/time in UTC; use it instead of guessing today's date.",
      parameters: Type.Object({}),
      execute: async () => {
        const date = now();
        const iso = date.toISOString();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              iso,
              date: iso.slice(0, 10),
              time: `${iso.slice(11, 19)}Z`,
              timezone: "UTC",
              weekday: weekdays[date.getUTCDay()],
              epochMs: date.getTime(),
            }),
          }],
          details: {},
        };
      },
    });
  };
}
