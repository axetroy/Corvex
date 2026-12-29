// @ts-nocheck
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env): string {
  return execFileSync(
    process.execPath,
    ["--import", "tsx", join(process.cwd(), "src", "cli.ts"), ...args],
    { encoding: "utf8", env },
    { timeout: 20_000 },
  );
}

describe("CLI", () => {
  it("loads --env before resolving the default storage paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "corvex-cli-env-"));
    const envPath = join(root, ".env");
    try {
      await writeFile(envPath, [
        `CORVEX_STORAGE_ROOT=${root}`,
        `CORVEX_DATABASE=${join(root, "state.db")}`,
        "CORVEX_LISTEN=127.0.0.1:9090",
      ].join("\n"));
      const env = { ...process.env };
      for (const name of ["CORVEX_STORAGE_ROOT", "CORVEX_DATABASE", "CORVEX_LISTEN"]) delete env[name];
      const output = runCli(["context-report", "--env", envPath, "--limit", "1", "--min-turns", "0"], env);
      expect(output).toContain("# Context governance report");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("rejects removed commands and config flags", async () => {
    const root = await mkdtemp(join(tmpdir(), "corvex-cli-usage-"));
    const env = { ...process.env, CORVEX_STORAGE_ROOT: root, CORVEX_DATABASE: join(root, "state.db") };
    try {
      for (const args of [["worker"], ["check-config"], ["--config", "config.yaml", "server"]]) {
        let output = "";
        try {
          execFileSync(
            process.execPath,
            ["--import", "tsx", join(process.cwd(), "src", "cli.ts"), ...args],
            { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env },
          );
        } catch (error) {
          const failure = error as Error & { stderr?: string };
          output = `${failure.stderr ?? ""}${failure.message}`;
        }
        expect(output, args.join(" ")).toContain("Corvex stopped");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);
});
