// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(`src/app/ui/${path}`, "utf8");
}

describe("conversation checkpoint marker", () => {
  it("renders an inline VSCode-style checkpoint with restore and fork", () => {
    const marker = source("components/ConversationCheckpointMarker.tsx");
    expect(marker).toContain("conversation-checkpoint-marker");
    expect(marker).toContain("copy.gitChangesRestore");
    expect(marker).toContain("copy.gitChangesFork");
    expect(marker).toContain("FiGitBranch");
    expect(marker).toContain("FiRotateCcw");
    expect(marker).not.toContain("Modal.confirm");
  });

  it("calls the checkpoint APIs and navigates after fork", () => {
    const marker = source("components/ConversationCheckpointMarker.tsx");
    expect(marker).toContain("/checkpoint`");
    expect(marker).toContain("/restore`");
    expect(marker).toContain("/fork`");
    expect(marker).toContain("onConversationChange?.(created.conversationId)");
    expect(marker).toContain("}, [conversationId, turnId]);");
    expect(marker).toContain("定时刷新必须保留已有检查点");
  });

  it("sits between turns and reveals actions on hover", () => {
    const page = source("pages/ConversationsPage.tsx");
    expect(page).toContain('role: "divider"');
    expect(page).toContain("checkpoint-${message.id}");
    expect(page).toContain("return [...checkpointItems, bubble];");
    // 检查点自持刷新节奏，历史气泡不再订阅 App 的 15s 轮询 token。
    expect(page).toContain("setPollToken((value) => value + 1)");
    expect(page).toContain("onRefresh()");
    const marker = source("components/ConversationCheckpointMarker.tsx");
    expect(marker).toContain("conversation-checkpoint-button");
    expect(marker).toContain("<FiRotateCcw");
    expect(marker).toContain("<FiGitBranch");
    expect(marker).not.toContain("conversation-checkpoint-dot");
    expect(marker).not.toContain("conversation-checkpoint-line");
    const css = source("components/ConversationCheckpointMarker.css");
    expect(css).toContain(".conversation-checkpoint-marker:hover");
    expect(css).toContain("width: 100%");
    expect(css).toContain("opacity: 0");
    expect(css).toContain(".conversation-checkpoint-marker::before");
    expect(css).toContain("content: \"\"");
    expect(css).not.toContain("conversation-checkpoint-dot");
    expect(css).toContain("var(--primary)");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("memoizes the marker and mounts its polling body only after a checkpoint appears", () => {
    // 多轮长会话：memo 壳 + 仅出现过检查点才挂内部轮询体，避免每个历史轮次都挂
    // 15s 定时器与 checkpoint API 调用；绝大多数轮次没有检查点。
    const marker = source("components/ConversationCheckpointMarker.tsx");
    expect(marker).toContain("export const ConversationCheckpointMarker = memo(");
    expect(marker).toContain("function CheckpointBody(");
    expect(marker).toContain("const [hasCheckpoint, setHasCheckpoint] = useState(false);");
    expect(marker).toContain("hasCheckpoint ? (");
    expect(marker).toContain("<CheckpointBody");
    expect(marker).toContain("onChanged={handleOnChanged}");
  });
});
