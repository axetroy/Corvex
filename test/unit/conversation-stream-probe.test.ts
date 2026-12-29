// @ts-nocheck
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
    expect(probe).toContain("getConversationTurnState(");
    expect(probe).not.toContain("getConversationTurn(");
    // 订阅前的终态判断同样只需要状态。
    const routeStart = source.indexOf('"/api/ops/conversations/:id/turns/:turnId/stream"');
    const route = source.slice(routeStart, probeStart);
    expect(route).toContain("getConversationTurnState(");
    expect(route).not.toContain("getConversationTurn(");
  });

  it("只有单轮详情接口读取整轮，其余路由只做存在性校验", async () => {
    const source = await read("src/app/http/ops/conversations.ts");
    // 整轮读取（轨迹 + 时间线 + 执行步骤）只允许留在 GET /turns/:turnId 这一处。
    expect(source.match(/getConversationTurn\(/g)?.length ?? 0).toBe(1);
    expect(source).not.toContain("getConversationTurnStatus(");
    // 归属/存在性校验必须走轻量查询。
    expect(source).toContain("hasConversationTurn(");
    expect(source).not.toContain("ctx.store.getConversationTurn(conversationId, turnId))\n      sendJson(reply, 404");
  });

  it("运行器只在需要状态时读状态，不读整轮", async () => {
    const source = await read("src/app/conversation-runner.ts");
    // 唯一保留的整轮读取是检查点兜底里的实现细节，其余状态判断都应走轻量查询。
    expect(source.match(/getConversationTurn\(/g)?.length ?? 0).toBe(0);
    expect(source).toContain("getConversationTurnState(");
  });
});
