// @ts-nocheck
import { describe, expect, it } from "vitest";
import { readSkillFilesFromArchive } from "../../src/agent/skill-import.js";
import { computeSkillHash } from "../../src/agent/skill-store.js";
import { skillFolderFromPath, updatableSkillSource } from "../../src/app/http/ops/skill-management.js";

/** CRC32（ZIP store 模式需要），仅供测试构造最小压缩包。 */
function crc32(buffer: Buffer): number {
  let crc = -1;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ -1) >>> 0;
}

function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text, "utf8");
    const nameBuffer = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    locals.push(local, nameBuffer, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, end]);
}

const skillFile = "---\nname: demo\ndescription: Demo skill\n---\n\nDo demo carefully.\n";

describe("skill update support", () => {
  it("hashes only the files under the installed skill folder", async () => {
    const archive = zip({
      "skills/demo/SKILL.md": skillFile,
      "skills/demo/extra.txt": "asset\r\n",
      "skills/other/SKILL.md": "---\nname: other\ndescription: Other\n---\n",
    });
    const files = await readSkillFilesFromArchive(archive, "skills/demo");
    expect(files.map((file) => file.path).sort()).toEqual(["SKILL.md", "extra.txt"]);
    const hash = computeSkillHash(files);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    const changed = zip({
      "skills/demo/SKILL.md": skillFile.replace("carefully", "roughly"),
      "skills/demo/extra.txt": "asset\r\n",
    });
    expect(computeSkillHash(await readSkillFilesFromArchive(changed, "skills/demo"))).not.toBe(hash);
  });

  it("rebuilds download sources only for remote skills", () => {
    const base = {
      computedHash: "a".repeat(64), installedAt: "", updatedAt: "",
    };
    expect(updatableSkillSource({ ...base, source: "github", sourceType: "github", sourceUrl: "", sourceValue: "owner/repo", ref: "main" }))
      .toEqual({ channel: "github", value: "owner/repo", ref: "main" });
    expect(updatableSkillSource({ ...base, source: "gitlab", sourceType: "gitlab", sourceUrl: "", sourceValue: "group/project" }))
      .toEqual({ channel: "gitlab", value: "group/project" });
    expect(updatableSkillSource({ ...base, source: "url", sourceType: "url", sourceUrl: "https://example.com/s.zip", sourceValue: "https://example.com/s.zip" }))
      .toEqual({ channel: "url", value: "https://example.com/s.zip" });
    expect(updatableSkillSource({ ...base, source: "manual", sourceType: "manual", sourceUrl: "", sourceValue: "" }))
      .toBeUndefined();
    expect(updatableSkillSource({ ...base, source: "system", sourceType: "system", sourceUrl: "", sourceValue: "demo" }))
      .toBeUndefined();
  });

  it("derives the archive folder from the recorded SKILL.md path", () => {
    expect(skillFolderFromPath("skills/demo/SKILL.md")).toBe("skills/demo");
    expect(skillFolderFromPath("SKILL.md")).toBe(".");
    expect(skillFolderFromPath(undefined)).toBe(".");
  });
});
