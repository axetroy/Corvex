import { useEffect, useRef } from "react";

/**
 * 受「标签页可见性」约束的轮询定时器：
 * - enabled 为 false 时不启动（例如没有活跃轮次、没有排队消息）。
 * - 标签页在后台（document.hidden）时跳过本次 tick，避免后台空转请求。
 * - 回到前台时立即补跑一次，而不是等到下一个周期。
 *
 * 回调通过 ref 持有，调用方无需用 useCallback 包裹，也不会因回调引用变化重启定时器。
 */
export function useVisibilityGatedInterval(
  callback: () => void,
  intervalMs: number,
  enabled: boolean,
): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    if (!enabled) return;
    let lastTick = Date.now();
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      lastTick = Date.now();
      callbackRef.current();
    }, intervalMs);
    const onVisibilityChange = () => {
      if (!document.hidden && Date.now() - lastTick >= intervalMs) callbackRef.current();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs, enabled]);
}