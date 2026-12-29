// @ts-nocheck
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

describe("landing particle layer", () => {
  const particles = source("src/app/ui/components/LandingParticles.tsx");

  it("draws cached glow sprites instead of per-particle shadow blur", () => {
    // 每帧给每个粒子设置 shadowBlur 是首页最大的绘制开销，改为预渲染精灵。
    expect(particles).toContain("function createGlowSprite(");
    expect(particles).toContain("context.drawImage(sprite");
    // 注释会提到旧的 shadowBlur，这里断言的是不再有实际绘制调用。
    expect(particles).not.toContain("context.shadowBlur");
    expect(particles).not.toContain("context.shadowColor");
  });

  it("pauses the animation loop while the tab is hidden", () => {
    expect(particles).toContain("if (document.hidden) return;");
  });
});
