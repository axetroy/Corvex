import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");

describe("轮次流探针", () => {
  it("只读轮次状态，不加载整轮轨迹", async () => {
    const source = await read("src/app/http/ops/conversations.ts");
    // 探针每 5 秒触发一次；走 getConversationTurn 会连带解析整轮轨迹（单轮可达 600 KB）。
    const probeStart = source.indexOf("probe = setInterval");
    expect(probeStart).toBeGreaterThan(-1);
    const probe = source.slice(probeStart, source.indexOf("probe.unref()", probeStart));
    expect(probe).toContain("getConversationTurnStatus(");
    expect(probe).not.toContain("getConversationTurn(");
    // 订阅前的终态判断同样只需要状态。
    const routeStart = source.indexOf('"/api/ops/conversations/:id/turns/:turnId/stream"');
    const route = source.slice(routeStart, probeStart);
    expect(route).toContain("getConversationTurnStatus(");
    expect(route).not.toContain("getConversationTurn(");
  });
});
