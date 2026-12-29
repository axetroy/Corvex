// @ts-nocheck
import { describe, expect, it } from "vitest";
import { readCookie } from "../../src/app/http/auth.js";

describe("readCookie", () => {
  it("reads the first matching cookie and decodes it", () => {
    expect(readCookie("a=1; corvex_session=abc%20def; b=2", "corvex_session")).toBe("abc def");
  });

  it("returns empty when the cookie is missing", () => {
    expect(readCookie("a=1; b=2", "corvex_session")).toBe("");
    expect(readCookie(undefined, "corvex_session")).toBe("");
  });

  it("does not throw on malformed percent-encoding", () => {
    // 攻击者可控的畸形 Cookie 不应让整个请求 500。
    expect(() => readCookie("corvex_session=%", "corvex_session")).not.toThrow();
    expect(readCookie("corvex_session=%", "corvex_session")).toBe("");
  });
});