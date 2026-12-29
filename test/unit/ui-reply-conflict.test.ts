// @ts-nocheck
import { describe, expect, it } from "vitest";
import { messageConflictError } from "../../src/app/ui/lib/api";
import { en } from "../../src/app/ui/lib/i18n";

describe("send reply 409 conflict copy", () => {
  it("maps known conflicts to specific interface copy", () => {
    expect(messageConflictError({ error: "conversation already has an active turn" }, en)).toBe(en.conversationTurnActive);
    expect(messageConflictError({ error: "conversation turn is not running" }, en)).toBe(en.interruptUnavailable);
    expect(messageConflictError({ error: "conversation turn is not writable" }, en)).toBe(en.interruptUnavailable);
    expect(messageConflictError({ error: "wait for the current turn to finish before sending with uploads" }, en))
      .toBe(en.attachmentTurnActive);
  });

  it("shows the server error verbatim instead of blaming the branch for every 409", () => {
    expect(messageConflictError({ error: "尚未选择模型，请先在「设置 → 模型」中配置并激活模型。" }, en))
      .toBe("尚未选择模型，请先在「设置 → 模型」中配置并激活模型。");
    expect(messageConflictError({ error: "conversation turn is not writable" }, en)).not.toBe(en.targetChanged);
  });

  it("falls back only when the server provides no error text", () => {
    expect(messageConflictError({}, en)).toBe(en.targetChanged);
    expect(messageConflictError({ error: "   " }, en)).toBe(en.targetChanged);
  });
});
