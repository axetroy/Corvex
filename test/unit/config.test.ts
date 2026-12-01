import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyEnvOverrides,
  createDefaultConfig,
  defaultDatabasePath,
  defaultStorageRoot,
  loadConfig,
  migrateStorage,
  validateConfig,
  type CorvexConfig,
} from "../../src/config/config.js";

const envNames = [
  "CORVEX_LISTEN", "CORVEX_GITLAB_BASE_URL", "CORVEX_STORAGE_ROOT", "CORVEX_DATABASE",
  "CORVEX_MODEL_BASE_URL", "CORVEX_MODEL_NAME", "CORVEX_EXECUTION_ENABLED",
  "CORVEX_EXECUTION_BACKEND", "CORVEX_EXECUTION_SANDBOX_IMAGE", "CORVEX_EXECUTION_SANDBOX_SOCKET",
  "CORVEX_EXECUTION_SANDBOX_TMPFS_SIZE_MB", "CORVEX_EXECUTION_SANDBOX_LOG_MAX_SIZE_MB",
] as const;

const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of envNames) {
    const value = originalEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function validConfig(): CorvexConfig {
  return {
    server: { listen: "127.0.0.1:8080", readTimeout: 5000, shutdownTimeout: 30000 },
    operations: { username: "", password: "" },
    gitlab: {
      baseUrl: "https://gitlab.example.com",
      oauthClientId: "",
      oauthClientSecret: "",
      oauthRedirectUri: "",
    },
    storage: {
      root: "./data", database: "./data/state.db", retentionDays: 90, auditRetentionDays: 365,
      conversationWorkspaceTtlMinutes: 60, conversationWorkspaceMax: 8,
      conversationWorkspaceMaxMb: 2048,
    },
    agent: {
      responseLanguage: "en",
      baseUrl: "https://api.openai.com/v1",
      model: "",
      apiKey: "",
      requestTimeout: 120000,
      sessionTimeout: 30 * 60_000,
      responseStallTimeout: 3 * 60_000,
      maxOutputTokens: 4096,
      dailyTokenBudget: 0,
      webEnabled: true,
      webBlockedHosts: [],
      skillPaths: [],
      contextWindow: 131_072,
      maxInputTokens: 0,
      historyTokenBudget: 24_000,
      turnToolResultBytes: 256 << 10,
      compactionReserveTokens: 16_384,
      compactionKeepRecentTokens: 20_000,
      summaryEnabled: true,
    },
  };
}

describe("configuration without a YAML file", () => {
  it("defaults all data paths to ~/.corvex", () => {
    expect(defaultStorageRoot).toBe(join(homedir(), ".corvex"));
    expect(defaultDatabasePath).toBe(join(defaultStorageRoot, "state", "corvex.db"));
    expect(createDefaultConfig().storage).toMatchObject({ root: defaultStorageRoot, database: defaultDatabasePath });
  });

  it("applies documented environment overrides", () => {
    const config = createDefaultConfig();
    process.env.CORVEX_LISTEN = "127.0.0.1:9090";
    process.env.CORVEX_GITLAB_BASE_URL = "https://gitlab.override.example";
    process.env.CORVEX_STORAGE_ROOT = join(tmpdir(), "corvex-env-storage");
    process.env.CORVEX_DATABASE = join(tmpdir(), "corvex-env-storage", "state", "override.db");
    process.env.CORVEX_MODEL_BASE_URL = "https://model.example/v1";
    process.env.CORVEX_MODEL_NAME = "model-x";
    process.env.CORVEX_EXECUTION_ENABLED = "true";
    process.env.CORVEX_EXECUTION_BACKEND = "local";
    applyEnvOverrides(config);
    expect(config.server.listen).toBe("127.0.0.1:9090");
    expect(config.gitlab.baseUrl).toBe("https://gitlab.override.example");
    expect(config.storage.root).toBe(join(tmpdir(), "corvex-env-storage"));
    expect(config.storage.database).toBe(join(tmpdir(), "corvex-env-storage", "state", "override.db"));
    expect(config.agent.baseUrl).toBe("https://model.example/v1");
    expect(config.agent.model).toBe("model-x");
    expect(config.execution.enabled).toBe(true);
    expect(config.execution.backend).toBe("local");
  });

  it("loads defaults and creates storage directories using env overrides", async () => {
    const root = await mkdtemp(join(tmpdir(), "corvex-load-"));
    process.env.CORVEX_STORAGE_ROOT = root;
    process.env.CORVEX_DATABASE = join(root, "state", "corvex.db");
    try {
      const config = await loadConfig();
      expect(config.agent.responseStallTimeout).toBe(180_000);
      expect(config.agent.turnToolResultBytes).toBe(256 << 10);
      expect(config.operations).toEqual({ username: "", password: "" });
      await expect(readFile(join(root, "state", "corvex.db"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("migrates legacy ./data once into the target home directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "corvex-migrate-"));
    const cwd = join(root, "workspace");
    const target = join(root, "home", ".corvex");
    try {
      await mkdir(join(cwd, "data", "corvex", "skills"), { recursive: true });
      await mkdir(join(cwd, "data", "state"), { recursive: true });
      await writeFile(join(cwd, "data", "corvex", "skills", "demo.md"), "skill");
      await writeFile(join(cwd, "data", "state", "corvex.db"), "database");

      const first = await migrateStorage(target, join(target, "state", "corvex.db"), cwd);
      expect(first.migrated).toBe(true);
      expect(await readFile(join(target, "state", "corvex.db"), "utf8")).toBe("database");
      expect(await readFile(join(target, "skills", "demo.md"), "utf8")).toBe("skill");
      expect(await migrateStorage(target, join(target, "state", "corvex.db"), cwd)).toEqual({ migrated: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("validateConfig", () => {
  it("accepts a valid configuration with the agent disabled", () => {
    expect(() => validateConfig(validConfig())).not.toThrow();
  });

  it("requires operations credentials to be set together and validates them when present", () => {
    const config = validConfig();
    config.operations.username = "operator";
    expect(() => validateConfig(config)).toThrow("both operations username and password must be set together");
    config.operations.password = "short";
    expect(() => validateConfig(config)).not.toThrow();
    config.operations.username = "bad:name";
    expect(() => validateConfig(config)).toThrow("operations console credentials contain invalid characters");
  });

  it("requires all GitLab OAuth settings together when configured", () => {
    const config = validConfig();
    config.gitlab.oauthClientId = "client";
    expect(() => validateConfig(config)).toThrow("GitLab OAuth requires client ID");
    config.gitlab.oauthClientSecret = "secret";
    config.gitlab.oauthRedirectUri = "https://corvex.example.com/auth/gitlab/callback";
    expect(() => validateConfig(config)).not.toThrow();
  });

  it("defers the GitLab base URL to the console settings", () => {
    const config = validConfig();
    config.gitlab.baseUrl = "";
    expect(() => validateConfig(config)).not.toThrow();
    config.gitlab.baseUrl = "not-a-url";
    expect(() => validateConfig(config)).toThrow("gitlab.base_url must be a valid HTTP(S) URL");
  });

  it("validates the per-conversation workspace size limit", () => {
    const config = validConfig();
    expect(() => validateConfig(config)).not.toThrow();
    config.storage.conversationWorkspaceMaxMb = 0;
    expect(() => validateConfig(config)).toThrow("conversation_workspace_max_mb");
  });

  it("rejects credential-bearing model URLs", () => {
    const config = validConfig();
    config.agent.baseUrl = "https://user:pass@example.com/v1";
    expect(() => validateConfig(config)).toThrow("agent.base_url");
  });

  it("validates optional blocked hostnames", () => {
    const config = validConfig();
    config.agent.webBlockedHosts = ["*.corp.dev"];
    expect(() => validateConfig(config)).toThrow("web_blocked_hosts must contain DNS hostnames");
    config.agent.webBlockedHosts = ["untrusted.corp.dev"];
    expect(() => validateConfig(config)).not.toThrow();
  });

  it("keeps shared GitLab tokens out of the config surface", () => {
    const config = validConfig();
    expect(config.gitlab).not.toHaveProperty("readToken");
    expect(config.gitlab).not.toHaveProperty("writeToken");
    expect(config.agent).toMatchObject({ webEnabled: true, webBlockedHosts: [] });
  });
});
