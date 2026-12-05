import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("conversation render performance", () => {
  const page = source("src/app/ui/pages/ConversationsPage.tsx");

  it("memoizes the per-message markdown renderer so history is not re-parsed", () => {
    expect(page).toContain("const AssistantMarkdown = memo(");
    expect(page).toContain("<AssistantMarkdown text={text} codeComponentsProps={codeComponentsProps} />");
    // 每条消息正文走 memo 组件，避免流式刷新 / 轮询时整段历史 Markdown 重解析。
    expect(page).toContain("const MessageContent = memo(");
  });

  it("splits streaming and history bubbles so a 60ms flush only re-renders the active turn", () => {
    // 历史气泡与流式气泡各自 memo 化；流式 60ms 刷新只重建正在输出的那一条。
    expect(page).toContain("const MessageBubble = memo(");
    expect(page).toContain("const historyBubbleItems: ReactElement[] = useMemo(");
    expect(page).toContain("const streamingBubbleItems: ReactElement[] = useMemo(");
    expect(page).toContain("const bubbleItems: ReactElement[] = useMemo(");
    expect(page).toContain("const baseTranscript = useMemo(");
    expect(page).toContain("const turnNavItems = useMemo(");
  });

  it("pre-groups subagents by turn instead of filtering per message", () => {
    expect(page).toContain("const subagentsByTurn = useMemo(");
    expect(page).toContain("subagentsByTurn.get(message.turnId)");
    expect(page).not.toContain("allSubagents.filter((item) => item.turnId === message.turnId)");
  });

  it("throttles the transcript scroll handler with requestAnimationFrame", () => {
    expect(page).toContain("scrollRafRef");
    expect(page).toContain("window.requestAnimationFrame(measureTranscriptScroll)");
    expect(page).toContain("window.cancelAnimationFrame(scrollRafRef.current)");
  });
});