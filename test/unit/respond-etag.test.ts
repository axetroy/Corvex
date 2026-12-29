// @ts-nocheck
import { describe, expect, it } from "vitest";
import { etagMatches, jsonEtag } from "../../src/app/http/respond.js";

describe("json response ETag", () => {
  it("derives a stable strong ETag from the response body", () => {
    const etag = jsonEtag('{"id":"a"}');
    expect(etag).toBe(jsonEtag('{"id":"a"}'));
    expect(etag.startsWith('"')).toBe(true);
    expect(etag.endsWith('"')).toBe(true);
    // 内容不同必须得到不同 ETag，否则界面会永远拿到 304。
    expect(etag).not.toBe(jsonEtag('{"id":"b"}'));
  });

  it("matches exact, weak and wildcard if-none-match candidates", () => {
    const etag = jsonEtag("payload");
    expect(etagMatches(undefined, etag)).toBe(false);
    expect(etagMatches("", etag)).toBe(false);
    expect(etagMatches(etag, etag)).toBe(true);
    expect(etagMatches(`"other", ${etag}`, etag)).toBe(true);
    expect(etagMatches(`W/${etag}`, etag)).toBe(true);
    expect(etagMatches("*", etag)).toBe(true);
    expect(etagMatches('"other"', etag)).toBe(false);
  });
});
