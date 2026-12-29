// @ts-nocheck
import { describe, expect, it } from "vitest";
import { conversationRowLimit, loadedRowWindow } from "../../src/app/ui/lib/listWindow.js";

describe("sidebar list row window", () => {
  it("mounts every row when the list is short", () => {
    expect(loadedRowWindow(0, conversationRowLimit)).toEqual({ mounted: 0, hidden: 0 });
    expect(loadedRowWindow(10, conversationRowLimit)).toEqual({ mounted: 10, hidden: 0 });
    expect(loadedRowWindow(conversationRowLimit, conversationRowLimit)).toEqual({
      mounted: conversationRowLimit,
      hidden: 0,
    });
  });

  it("caps the mounted rows and reports how many stay hidden", () => {
    expect(loadedRowWindow(300, conversationRowLimit)).toEqual({
      mounted: conversationRowLimit,
      hidden: 300 - conversationRowLimit,
    });
  });

  it("mounts nothing when the limit is not positive", () => {
    expect(loadedRowWindow(5, 0)).toEqual({ mounted: 0, hidden: 5 });
    expect(loadedRowWindow(5, -1)).toEqual({ mounted: 0, hidden: 5 });
  });

  it("never reports negative hidden rows", () => {
    expect(loadedRowWindow(-3, conversationRowLimit)).toEqual({ mounted: 0, hidden: 0 });
  });
});
