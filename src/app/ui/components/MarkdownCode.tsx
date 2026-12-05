import { isValidElement, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { ComponentProps } from "@ant-design/x-markdown";
import type { Copy } from "../lib/i18n.js";
import { highlightCode, highlightCodePending } from "../lib/codeHighlight.js";
import { CopyButton } from "./CopyButton.js";

/** 图表渲染器按需加载，普通代码块不会引入 Mermaid 的体积。 */
const MarkdownDiagram = lazy(() => import("./MarkdownDiagram.js"));

/** 从 XMarkdown 传入的已解析 React 子节点里取回纯文本源码。 */
function nodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return "";
}

interface CodeProps extends ComponentProps {
  /** 由 componentsProps 注入，保持组件引用稳定。 */
  copy?: Copy;
  copiedLabel?: string;
  failedLabel?: string;
  diagramLoadingLabel?: string;
  diagramFailedLabel?: string;
}

/** 代码块 token 配色按需加载：首屏无代码块时不下载样式。 */
function useHighlightStyle(): void {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (loaded) return;
    let active = true;
    void import("../lib/highlight-theme.css").then(() => {
      if (active) setLoaded(true);
    }).catch(() => {
      // 样式加载失败时保留默认文本色，不影响代码可读性。
      if (active) setLoaded(true);
    });
    return () => { active = false; };
  }, [loaded]);
}

/** 替换 XMarkdown 的 code 节点：块级代码高亮并提供复制，行内代码保持原样。 */
function MarkdownCode({ children, block, lang, streamStatus, copy, copiedLabel, failedLabel, diagramLoadingLabel, diagramFailedLabel }: CodeProps) {
  if (!block) return <code>{children}</code>;
  useHighlightStyle();
  const source = nodeText(children);
  const language = (lang ?? "").split(/\s+/)[0]?.toLowerCase();
  if (language === "mermaid" || language === "flowchart") {
    // 流式生成中的围栏可能不完整，等文本落定再渲染，避免反复报错。
    if (streamStatus === "loading") return <span className="conversation-diagram pending" />;
    return (
      <Suspense fallback={<span className="conversation-diagram pending" />}>
        <MarkdownDiagram
          source={source}
          loadingLabel={diagramLoadingLabel ?? "Rendering diagram…"}
          failedLabel={diagramFailedLabel ?? "Diagram failed to render"}
        />
      </Suspense>
    );
  }
  // 流式生成中的代码块不完整：跳过高亮只保留转义文本，避免每个 60ms 刷新都重跑
  // 自动语言检测；正文落定（streamStatus 离开 loading）后按正常路径高亮。
  const streaming = streamStatus === "loading";
  const html = streaming ? highlightCodePending(source) : highlightCode(source, lang);
  return (
    <span className="conversation-code-block">
      {/* 流式生成中的代码块不完整，不提供复制。 */}
      {copy && !streaming ? (
        <CopyButton
          value={source}
          copy={copy}
          className="conversation-code-copy"
          copiedLabel={copiedLabel ?? copy.copyMessage}
          failedLabel={failedLabel ?? copy.copyMessage}
        />
      ) : null}
      <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
    </span>
  );
}

/** 稳定的 components 引用，避免流式渲染时因为内联对象导致代码块反复挂载。 */
export const markdownCodeComponents = { code: MarkdownCode };
