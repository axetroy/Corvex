// @ts-nocheck
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { createImageViewExtension } from "../../../src/agent/extensions/image-view/index";
import type { ReadRoot } from "../../../src/agent/fs/virtual-path";

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

type Content = { type: string; text?: string; data?: string; mimeType?: string };
type FakeTool = {
  name: string;
  description: string;
  execute: (id: string, params: Record<string, unknown>) => Promise<{
    content: Content[];
    isError?: boolean;
  }>;
};

let directory = "";

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

async function setup() {
  directory = await mkdtemp(join(tmpdir(), "corvex-image-view-"));
  const uploadRoot = join(directory, "uploads", "att-1");
  await mkdir(uploadRoot, { recursive: true });
  await writeFile(join(uploadRoot, "pixel.png"), pixel);
  await writeFile(join(uploadRoot, "notes.txt"), "not an image");
  const roots: ReadRoot[] = [
    { scheme: "worktree", label: "", path: directory },
    { scheme: "upload", label: "att-1", path: uploadRoot },
  ];
  const tools = new Map<string, FakeTool>();
  const pi = { registerTool: (tool: FakeTool) => { tools.set(tool.name, tool); } } as unknown as ExtensionAPI;
  createImageViewExtension({ roots, maxBytes: 1 << 20 })(pi);
  return tools.get("view_image")!;
}

describe("view_image tool", () => {
  it("returns image content for an uploaded image", async () => {
    const tool = await setup();
    const result = await tool.execute("c1", { path: "upload://att-1/pixel.png" });
    expect(result.isError).toBeUndefined();
    const image = result.content.find((part) => part.type === "image");
    expect(image?.mimeType).toBe("image/png");
    expect(image?.data).toBe(pixel.toString("base64"));
    expect(result.content.some((part) => part.type === "text")).toBe(true);
  });

  it("rejects host paths, worktree paths and unknown upload roots", async () => {
    const tool = await setup();
    for (const path of ["/etc/passwd", "worktree://pixel.png", "upload://missing/pixel.png"]) {
      const result = await tool.execute("c1", { path });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).not.toContain(directory);
    }
  });

  it("rejects text files and oversized images", async () => {
    const tool = await setup();
    const text = await tool.execute("c1", { path: "upload://att-1/notes.txt" });
    expect(text.isError).toBe(true);
    expect(text.content[0]?.text).toContain("PNG, JPEG, GIF and WebP");

    const roots: ReadRoot[] = [{ scheme: "upload", label: "att-1", path: join(directory, "uploads", "att-1") }];
    const tools = new Map<string, FakeTool>();
    const pi = { registerTool: (tool: FakeTool) => { tools.set(tool.name, tool); } } as unknown as ExtensionAPI;
    createImageViewExtension({ roots, maxBytes: 4 })(pi);
    const big = await tools.get("view_image")!.execute("c1", { path: "upload://att-1/pixel.png" });
    expect(big.isError).toBe(true);
    expect(big.content[0]?.text).toContain("exceeds the image size limit");
  });

  it("documents that it works for earlier turns", async () => {
    const tool = await setup();
    expect(tool.description).toContain("upload://");
  });
});
