import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("chat transcript width", () => {
  it("lets messages fill the conversation area", () => {
    const css = readFileSync("src/app/ui/pages/ConversationsPage.css", "utf8");
    const block = css.slice(css.indexOf(".conversation-transcript.ant-bubble-list {"), css.indexOf(".conversation-transcript .ant-bubble-list-scroll-box"));
    expect(block).toContain("width: 100%");
    expect(block).toContain("max-width: none");
    expect(block).not.toContain("max-width: 768px");
  });
});
