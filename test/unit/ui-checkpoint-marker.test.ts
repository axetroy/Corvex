import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(`src/app/ui/${path}`, "utf8");
}

describe("conversation checkpoint marker", () => {
  it("renders an inline VSCode-style checkpoint with restore and fork", () => {
    const marker = source("components/ConversationCheckpointMarker.tsx");
    expect(marker).toContain("conversation-checkpoint-marker");
    expect(marker).toContain("conversation-checkpoint-line");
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
  });

  it("sits between turns and reveals actions on hover", () => {
    const page = source("pages/ConversationsPage.tsx");
    expect(page).toContain('role: "divider"');
    expect(page).toContain("checkpoint-${message.id}");
    expect(page).toContain("return [...checkpointItem, bubble];");
    expect(page).toContain("refreshToken={refreshToken}");
    expect(page).toContain("onChanged={() => setPollToken((value) => value + 1)}");
    const marker = source("components/ConversationCheckpointMarker.tsx");
    expect(marker).toContain("is-idle");
    expect(marker).toContain("conversation-checkpoint-hover-content");
    const css = source("components/ConversationCheckpointMarker.css");
    expect(css).toContain(".conversation-checkpoint-marker:hover");
    expect(css).toContain(".ant-bubble-divider:hover");
    expect(css).toContain("width: 100%");
    expect(css).toContain(".ant-divider::before");
    expect(css).toContain(".ant-divider-rail");
    expect(css).toContain("opacity: 0");
    expect(css).toContain("var(--primary)");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
