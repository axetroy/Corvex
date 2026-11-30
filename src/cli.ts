import { writeFile } from "node:fs/promises";
import { initializeConfig, loadConfig, type ConfigRole } from "./config/config.js";
import { analyzeConversation, renderContextReport } from "./app/context-report.js";
import { applyRuntimeSettingRows } from "./config/settings.js";
import { CorvexServer } from "./app/server.js";
import { AppStore } from "./store.js";
import { errorMessage } from "./errors.js";
import { GitManager } from "./git/manager.js";

interface CliOptions {
  configPath: string;
  mode: "server" | "check-config";
  configRole: ConfigRole;
}

function parseArgs(args: string[]): CliOptions {
  let configPath = "configs/config.yaml";
  let configRole: ConfigRole | undefined;
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--config") {
      const value = args[++index];
      if (!value) throw new Error("--config requires a path");
      configPath = value;
    } else if (arg === "--for") {
      const value = args[++index];
      if (value !== "server" && value !== "storage") {
        throw new Error("--for must be server or storage");
      }
      configRole = value;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown option "${arg}"`);
    } else {
      positional.push(arg);
    }
  }
  if (
    positional.length > 1 ||
    (positional[0] && !["server", "check-config"].includes(positional[0]))
  ) {
    throw new Error("usage: corvex [--env path] [--config path] [--for server|storage] [server|check-config]");
  }
  const mode = (positional[0] as CliOptions["mode"] | undefined) ?? "server";
  if (mode !== "check-config" && configRole) {
    throw new Error("--for is only valid with check-config");
  }
  return {
    configPath,
    mode,
    configRole: configRole ?? "server",
  };
}

function loadEnvironmentFile(args: string[]): string[] {
  let envPath: string | undefined;
  const remaining: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--env") {
      if (envPath !== undefined) throw new Error("--env may only be specified once");
      const value = args[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--env requires a path");
      envPath = value;
      index++;
    } else {
      remaining.push(arg);
    }
  }
  if (envPath !== undefined) process.loadEnvFile(envPath);
  return remaining;
}

function parseInitArgs(args: string[]): string {
  let configPath = "configs/config.yaml";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg !== "--config") throw new Error(`unknown init option "${arg}"`);
    const value = args[++index];
    if (!value) throw new Error("--config requires a path");
    configPath = value;
  }
  return configPath;
}

async function runBackup(args: string[]): Promise<void> {
  let database = "";
  let output = "";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--database") database = args[++index] ?? "";
    else if (arg === "--output") output = args[++index] ?? "";
    else throw new Error(`unknown backup option "${arg}"`);
  }
  if (!database || !output) {
    throw new Error("usage: corvex backup --database <path> --output <new-path>");
  }
  const store = await AppStore.open(database);
  try {
    await store.backup(output);
    console.info("SQLite backup created", { output });
  } finally {
    store.close();
  }
}

async function runStorageCleanup(args: string[]): Promise<void> {
  let configPath = "configs/config.yaml";
  let olderThanDays = 1;
  let apply = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    const value = args[++index];
    if (!value) throw new Error(`${arg} requires a value`);
    if (arg === "--config") {
      configPath = value;
    } else if (arg === "--older-than-days") {
      olderThanDays = Number(value);
      if (!Number.isFinite(olderThanDays) || olderThanDays <= 0) {
        throw new Error("--older-than-days must be a positive number");
      }
    } else {
      throw new Error(`unknown storage option "${arg}"`);
    }
  }
  const config = await loadConfig(configPath, "storage");
  const store = await AppStore.open(config.storage.database);
  try {
    // 控制台里改过的运行时设置存在同一个 SQLite 里，CLI 也要遵守。
    applyRuntimeSettingRows(config, store.listRuntimeSettings());
    const manager = new GitManager(config.storage.root, config.gitlab.baseUrl);
    const startedAt = new Date().toISOString();
    const plan = await manager.cleanupStorage(
      store.pendingProjectIds(),
      new Date(Date.now() - olderThanDays * 24 * 60 * 60_000),
      apply,
      store.activeConversationIds(),
    );
    store.recordStorageCleanup({
      startedAt,
      finishedAt: new Date().toISOString(),
      source: "cli",
      applied: apply,
      olderThanDays,
      removedWorkspaces: plan.workspaces.length,
      removedMirrors: plan.mirrors.length,
      error: "",
    });
    console.info(JSON.stringify({ olderThanDays, ...plan }, null, 2));
  } finally {
    store.close();
  }
}

/** 离线生成上下文治理报告；不调用模型，也不改写任何会话。 */
async function runContextReport(args: string[]): Promise<void> {
  let configPath = "configs/config.yaml";
  let limit = 20;
  let minTurns = 10;
  let output: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--config") {
      const value = args[++index];
      if (!value) throw new Error("--config requires a path");
      configPath = value;
    } else if (arg === "--limit") {
      const value = args[++index];
      if (!value) throw new Error("--limit requires a number");
      limit = Number(value);
    } else if (arg === "--min-turns") {
      const value = args[++index];
      if (!value) throw new Error("--min-turns requires a number");
      minTurns = Number(value);
    } else if (arg === "--output") {
      const value = args[++index];
      if (!value) throw new Error("--output requires a path");
      output = value;
    } else {
      throw new Error(`unknown context-report argument: ${arg}`);
    }
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("--limit must be 1-100");
  if (!Number.isSafeInteger(minTurns) || minTurns < 0) throw new Error("--min-turns must be >= 0");
  const config = await loadConfig(configPath);
  const store = await AppStore.open(config.storage.database);
  try {
    const rows = [];
    for (const item of store.listConversationsForAnalysis(limit, minTurns)) {
      const conversation = store.getConversation(item.id);
      if (conversation) rows.push(await analyzeConversation(store, config, conversation));
    }
    const report = renderContextReport(rows);
    if (output) await writeFile(output, report, "utf8");
    else process.stdout.write(report);
  } finally {
    store.close();
  }
}

async function run(): Promise<void> {
  const args = loadEnvironmentFile(process.argv.slice(2));
  if (args[0] === "context-report") {
    await runContextReport(args.slice(1));
    return;
  }
  if (args[0] === "init") {
    const configPath = parseInitArgs(args.slice(1));
    await initializeConfig(configPath);
    console.info("Configuration template created", { path: configPath });
    return;
  }
  if (args[0] === "backup") {
    await runBackup(args.slice(1));
    return;
  }
  if (args[0] === "storage") {
    if (args[1] !== "cleanup") {
      throw new Error("usage: corvex storage cleanup [--env path] [--config path] [--older-than-days days] [--apply]");
    }
    await runStorageCleanup(args.slice(2));
    return;
  }
  const options = parseArgs(args);
  const config = await loadConfig(options.configPath, options.configRole);
  if (options.mode === "check-config") {
    console.info("Configuration is valid", { path: options.configPath });
    return;
  }
  const store = await AppStore.open(config.storage.database);
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    await new CorvexServer(config, store, options.configPath).run(controller.signal);
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    store.close();
  }
}

run().catch((error: unknown) => {
  console.error("Corvex stopped", {
    error: errorMessage(error),
  });
  process.exitCode = 1;
});
