import { useEffect, useState } from "react";
import type { MouseEvent } from "react";
import type { Copy } from "../lib/i18n.js";
import { copyText } from "../lib/clipboard.js";
import { CheckIcon, CopyIcon } from "./icons.js";
import "./CopyButton.css";

interface Props {
  /** 要复制的完整文本。 */
  value: string;
  copy: Copy;
  /** 默认提示；不传时用全局「复制」。 */
  label?: string;
  copiedLabel?: string;
  failedLabel?: string;
  /** 附加类名，供具体场景微调尺寸。 */
  className?: string;
  /** 位于可点击父容器内时阻断冒泡，避免误触父级操作。 */
  stopPropagation?: boolean;
}

/**
 * 统一复制按钮：图标、成功/失败反馈与交互在所有使用场景保持一致。
 * 不调用全局 message —— 控制台有 nonce CSP，静态弹层提示不可用。
 */
export function CopyButton({
  value, copy, label, copiedLabel, failedLabel, className = "", stopPropagation = false,
}: Props) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2_000);
    return () => window.clearTimeout(timer);
  }, [state]);

  const onCopy = async (event: MouseEvent<HTMLButtonElement>) => {
    if (stopPropagation) event.stopPropagation();
    try {
      await copyText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
  };

  const title = state === "copied"
    ? (copiedLabel ?? copy.codeCopied)
    : state === "failed" ? (failedLabel ?? copy.codeCopyFailed) : (label ?? copy.copyMessage);

  return (
    <button
      type="button"
      className={`ui-copy-button${state === "copied" ? " is-copied" : ""}${state === "failed" ? " is-failed" : ""}${className ? ` ${className}` : ""}`}
      onClick={(event) => void onCopy(event)}
      aria-label={title}
      title={title}
    >
      {state === "copied" ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}
