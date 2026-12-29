// @ts-nocheck
import { afterEach, describe, expect, it } from "vitest";
import { applyEnvOverrides, createDefaultConfig } from "../../src/config/config.js";

const envNames = [
  "CORVEX_EXECUTION_ENABLED", "CORVEX_EXECUTION_BACKEND", "CORVEX_EXECUTION_SANDBOX_IMAGE",
  "CORVEX_EXECUTION_SANDBOX_SOCKET", "CORVEX_EXECUTION_SANDBOX_TMPFS_SIZE_MB",
  "CORVEX_EXECUTION_SANDBOX_LOG_MAX_SIZE_MB",
] as const;

const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

describe("execution config", () => {
  afterEach(() => {
    for (const name of envNames) {
      const value = originalEnv[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("defaults execution to disabled with sandbox backend", () => {
    const config = createDefaultConfig();
    expect(config.execution).toMatchObject({
      enabled: false,
      backend: "sandbox",
      sandbox: { runtime: "docker", network: "bridge", timeoutMs: 600_000, maxOutputBytes: 256 << 10 },
      local: { allowUnsafe: false },
    });
  });

  it("applies execution environment overrides", () => {
    const config = createDefaultConfig();
    process.env.CORVEX_EXECUTION_ENABLED = "true";
    process.env.CORVEX_EXECUTION_BACKEND = "local";
    process.env.CORVEX_EXECUTION_SANDBOX_IMAGE = "corvex-exec:latest";
    process.env.CORVEX_EXECUTION_SANDBOX_SOCKET = "/var/run/docker.sock";
    process.env.CORVEX_EXECUTION_SANDBOX_TMPFS_SIZE_MB = "4096";
    process.env.CORVEX_EXECUTION_SANDBOX_LOG_MAX_SIZE_MB = "8";
    applyEnvOverrides(config);
    expect(config.execution).toMatchObject({
      enabled: true,
      backend: "local",
      sandbox: {
        image: "corvex-exec:latest",
        socket: "/var/run/docker.sock",
        tmpfsSizeMb: 4_096,
        logMaxSizeMb: 8,
      },
    });
  });

  it("ignores an invalid backend value and keeps the default", () => {
    const config = createDefaultConfig();
    process.env.CORVEX_EXECUTION_BACKEND = "vm";
    applyEnvOverrides(config);
    expect(config.execution.backend).toBe("sandbox");
  });
});