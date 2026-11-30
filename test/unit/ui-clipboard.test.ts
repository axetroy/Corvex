import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "../../src/app/ui/lib/clipboard.js";

function stubDom(copySucceeds = true) {
  const area = { value: "", setAttribute: vi.fn(), style: {}, select: vi.fn() };
  const appendChild = vi.fn();
  const removeChild = vi.fn();
  const execCommand = vi.fn(() => copySucceeds);
  vi.stubGlobal("document", {
    createElement: vi.fn(() => area),
    body: { appendChild, removeChild },
    execCommand,
  });
  return { area, appendChild, removeChild, execCommand };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("operations UI clipboard", () => {
  it("prefers the Clipboard API when available", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await copyText("hello");
    expect(writeText).toHaveBeenCalledWith("hello");
  });

  it("falls back to execCommand on non-secure HTTP pages", async () => {
    vi.stubGlobal("navigator", {});
    const dom = stubDom();
    await copyText("npm test");
    expect(dom.area.value).toBe("npm test");
    expect(dom.execCommand).toHaveBeenCalledWith("copy");
    expect(dom.appendChild).toHaveBeenCalled();
    expect(dom.removeChild).toHaveBeenCalled();
  });

  it("falls back when the Clipboard API rejects", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => { throw new Error("denied"); }) } });
    const dom = stubDom();
    await copyText("x");
    expect(dom.execCommand).toHaveBeenCalledWith("copy");
  });

  it("rejects and still cleans up when both paths fail", async () => {
    vi.stubGlobal("navigator", {});
    const dom = stubDom(false);
    await expect(copyText("x")).rejects.toThrow("copy rejected");
    expect(dom.removeChild).toHaveBeenCalled();
  });
});
