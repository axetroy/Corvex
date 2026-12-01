import { constants } from "node:fs";
import { access, cp, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import type { ResponseLanguage, ThinkingLevel } from "../model.js";
import { normalizeAllowedOrigin, parseSubmoduleHostTokens } from "../git/submodules.js";

export type { ResponseLanguage };

export interface CorvexConfig {
  server: {
    listen: string;
    readTimeout: number;
    shutdownTimeout: number;
  };
  operations: {
    username: string;
    password: string;
  };
  gitlab: {
    baseUrl: string;
    /** GitLab OAuth Application；留空时登录入口不可用，但站点仍可启动。 */
    oauthClientId: string;
    oauthClientSecret: string;
    oauthRedirectUri: string;
}
  storage: {
    root: string;
    database: string;
    retentionDays: number;
    auditRetentionDays: number;
    /** 对话常驻 worktree 的空闲存活时间（分钟）。 */
    conversationWorkspaceTtlMinutes: number;
    /** 对话常驻 worktree 的数量上限（按最近使用淘汰）。 */
    conversationWorkspaceMax: number;
    /** 单个 worktree 目录的大小上限（MiB）；超限只警告记录，不自动删除。 */
    conversationWorkspaceMaxMb: number;
  };
  scheduler: {
    /** 启动时是否补跑停机期间错过的单次任务；默认不补跑，由运维显式开启。 */
    replayMissed: boolean;
  };
  agent: {
    responseLanguage: ResponseLanguage;
    baseUrl: string;
    model: string;
    /** 当前模型的供应商展示名；来自控制台模型目录，仅用于展示，不参与连接。 */
    providerName?: string;
    /** 当前激活模型是否支持图片输入；由模型目录同步，决定附件是否走多模态。 */
    visionEnabled: boolean;
    /** 探测或超窗后自动下调模型上下文窗口；关闭后只按人工设置运行。 */
    autoContextTune?: boolean;
    /** 上下文超窗时最多收缩窗口重试几次；0 表示不重试。 */
    overflowRetryAttempts?: number;
    /** 模型请求遇到超时/限流/5xx 等瞬时错误时最多重试几次；0 表示不重试。 */
    llmRetryMaxAttempts?: number;
    /** 瞬时错误重试的初始退避（毫秒），之后按指数增长。 */
    llmRetryBaseDelayMs?: number;
    /** 瞬时错误重试退避的上限（毫秒）。 */
    llmRetryMaxDelayMs?: number;
    apiKey: string;
    requestTimeout: number;
    /** 单轮空闲超时：模型活动会续期，只有持续无进展才中止。 */
    sessionTimeout: number;
    /** 单轮墙钟硬顶：0 表示只按空闲超时续期，不设总时长上限。 */
    sessionMaxWallTime?: number;
    /** 等待模型响应期间无任何活动就中止本轮的时长；0 表示关闭。 */
    responseStallTimeout: number;
    maxOutputTokens: number;
    dailyTokenBudget: number;
    webEnabled: boolean;
    webBlockedHosts: string[];
    /** 是否注册 web_search 工具（按健康分调度的多个免费搜索后端）。 */
    webSearchEnabled: boolean;
    /** 每个对话轮次最多执行的搜索次数。 */
    webSearchMaxQueries: number;
    /** 免费搜索后端及优先级；按综合健康分排序后依次尝试。 */
    webSearchBackends: string[];
    /** 自托管 SearXNG 根地址；留空则跳过该后端。 */
    searxngBaseUrl: string;
    /** 可选 Tavily API key；设置后改用账号额度，留空走 keyless。 */
    tavilyApiKey: string;
    /** 可选 Exa API key；设置后走 Exa keyed API，留空走 keyless MCP。 */
    exaApiKey: string;
    /** 可选 You.com API key；设置后走 keyed API，留空走 keyless MCP。 */
    youApiKey: string;
    /** 可选 TinyFish API key；设置后才启用 TinySearch 后端。 */
    tinyfishApiKey: string;
    /** 每个对话轮次最多调用的 Git 工具次数；0 表示不限制。 */
    gitToolCallLimit: number;
    /** 是否请求模型输出推理过程；不支持推理的模型会忽略或由运行时关闭。 */
    reasoningEnabled: boolean;
    /** 本轮使用的思考等级；用户可在输入框旁覆盖。 */
    thinkingLevel: ThinkingLevel;
    /** 单任务模型调用轮次软上限，达到后要求收尾；0 表示不限制。 */
    taskMaxRounds: number;
    /** 单任务输出 token 软上限，达到后要求收尾；0 表示不限制。 */
    taskMaxOutputTokens: number;
    /** 是否启用任务级自动续跑（仅在设置了验收条件时生效）。 */
    taskContinuationEnabled: boolean;
    /** 单任务最大自动续跑轮数；防止无限续跑。 */
    taskContinuationMaxRounds: number;
    /** 单任务续跑累计输出 token 上限；0 表示不限制。 */
    taskContinuationMaxOutputTokens: number;
    /** 每日模型费用硬上限（USD）；0 表示不限制。 */
    maxCostUsd: number;
    /** provider 未上报费用时的输入 token 单价（USD / 百万 token）。 */
    costPerMillionInputUsd: number;
    /** provider 未上报费用时的输出 token 单价（USD / 百万 token）。 */
    costPerMillionOutputUsd: number;
    /** 进程内最大并发对话轮次；0 表示不限制。 */
    maxConcurrentTurns: number;
    /** 同一轮次内最大并发子代理数；0 表示禁用子代理。 */
    subagentMaxConcurrent: number;
    /** 允许的最大委派深度；1 表示子代理不能再委派。 */
    subagentMaxDepth: number;
    /** 子代理回传给父轮的最终文本字符上限。 */
    subagentOutputChars: number;
    /** 子代理结果在 UI 卡片中展示的字符上限。 */
    subagentResultChars: number;
    /** 写入型子代理补丁回传的字符上限。 */
    subagentPatchChars: number;
    /** 子代理活动轨迹最多保留的条数。 */
    subagentMaxSteps: number;
    /** 单任务模型调用轮次硬上限，达到后中止本轮；0 表示不限制。 */
    taskMaxRoundsHard?: number;
    /** 单任务输出 token 硬上限，达到后中止本轮；0 表示不限制。 */
    taskMaxOutputTokensHard?: number;
    /** 单任务工具调用硬上限，达到后中止本轮；0 表示不限制。 */
    maxToolCallsHard?: number;
    skillPaths: string[];
    /** 单个上传附件的字节上限；可由运维台覆盖。 */
    uploadMaxBytes: number;
    /** 单条消息最多附带的附件数。 */
    uploadMaxPerMessage: number;
    /** 单个会话累计保留的附件数。 */
    uploadMaxPerConversation: number;
    /** 会话提交正文末尾的 Agent 署名 trailer；空字符串表示不追加。 */
    commitTrailer: string;
    /** 找不到会话拥有者时使用的提交作者名。 */
    fallbackCommitAuthorName: string;
    /** 找不到会话拥有者时使用的提交作者邮箱。 */
    fallbackCommitAuthorEmail: string;
    /** 模型上下文窗口（token）；用于提示词预算与 SDK 压缩阈值。 */
    contextWindow: number;
    /** 单次请求输入 token 上限；0 表示由上下文窗口与输出预留推导。 */
    maxInputTokens: number;
    /** 对话历史注入模型上下文时的 token 预算，超出时按最近优先裁剪。 */
    historyTokenBudget: number;
    /** 单轮内工具结果累计字节的软阈值：达到后提示模型收窄读取，但不中止本轮。 */
    turnToolResultBytes: number;
    /** SDK 压缩预留 token：触发压缩的阈值 = context_window - reserve。 */
    compactionReserveTokens: number;
    /** SDK 压缩后保留的最近 token 数。 */
    compactionKeepRecentTokens: number;
    /** 是否启用跨轮滚动摘要，把被裁剪的历史压缩成持久化摘要。 */
    summaryEnabled: boolean;
    /** 是否在回复末尾附带下一步建议块，并在界面渲染可点击 chip。 */
    followupsEnabled: boolean;
    /** 每次回复附带的最大建议条数（1-5）。 */
    followupsCount: number;
    /** 是否把仓库根目录的 AGENTS.md 作为本轮项目指导注入。 */
    projectAgentsMd: boolean;
    /** 项目指导的最大字节数；超限截断。 */
    projectAgentsMdMaxBytes: number;
    /** 是否在每次模型请求前采集上下文快照；关闭后不增加请求延迟。 */
    contextInspectEnabled: boolean;
    /** 单次快照保留的最大条目数；超出时保留最近的条目。 */
    contextInspectMaxItems: number;
    /** 单条预览的最大字符数。 */
    contextInspectMaxPreviewChars: number;
    /** 允许拉取子模块的额外 origin；空表示只允许配置 GitLab 同源。 */
    submoduleAllowedHosts?: string[];
    /** 第三方 origin 的专用只读 token（JSON 对象），绝不回显到界面。 */
    submoduleHostTokens?: string;
  };
  execution: ExecutionConfig;
}

/**
 * 执行环境配置（自由命令 + 双后端）。安全边界配置，只放 YAML / 环境变量，
 * 不进运维台运行时设置，改后需重启。详见 execution-design.md。
 */
export interface ExecutionConfig {
  enabled: boolean;
  backend: "local" | "sandbox";
  sandbox: {
    runtime: "docker" | "podman";
    image: string;
    socket: string;
    memory: string;
    cpus: number;
    pidsLimit: number;
    /** 容器内 /tmp 与缓存目录的 tmpfs 大小（MiB）；与输出上限无关，避免包管理器 ENOSPC。 */
    tmpfsSizeMb: number;
    /** Docker json-file 日志单文件上限（MiB）；防止命令巨量输出撑爆宿主日志文件。 */
    logMaxSizeMb: number;
    /** Docker json-file 日志保留文件个数。 */
    logMaxFile: number;
    network: "none" | "bridge";
    readOnlyMounts: string[];
    timeoutMs: number;
    maxOutputBytes: number;
  };
  local: {
    allowUnsafe: boolean;
    timeoutMs: number;
    maxOutputBytes: number;
  };
}

/** 无配置文件时的默认数据目录：当前用户家目录下的 `.corvex`。 */
export const defaultStorageRoot = join(homedir(), ".corvex");
export const defaultDatabasePath = join(defaultStorageRoot, "state", "corvex.db");

const defaults: CorvexConfig = {
  server: { listen: "0.0.0.0:8080", readTimeout: 5_000, shutdownTimeout: 30_000 },
  operations: { username: "", password: "" },
  gitlab: {
    baseUrl: "",
    oauthClientId: "",
    oauthClientSecret: "",
    oauthRedirectUri: "",
  },
  storage: { root: "", database: "", retentionDays: 90, auditRetentionDays: 365, conversationWorkspaceTtlMinutes: 60, conversationWorkspaceMax: 8, conversationWorkspaceMaxMb: 2048 },
  scheduler: { replayMissed: false },
  agent: {
    responseLanguage: "en",
    baseUrl: "https://api.openai.com/v1",
    model: "",
    visionEnabled: false,
    autoContextTune: true,
    overflowRetryAttempts: 2,
    llmRetryMaxAttempts: 3,
    llmRetryBaseDelayMs: 1_000,
    llmRetryMaxDelayMs: 30_000,
    apiKey: "",
    requestTimeout: 120_000,
    sessionTimeout: 30 * 60_000,
    sessionMaxWallTime: 0,
    responseStallTimeout: 3 * 60_000,
    maxOutputTokens: 4096,
    dailyTokenBudget: 0,
    webEnabled: true,
    webBlockedHosts: [],
    webSearchEnabled: true,
    webSearchMaxQueries: 5,
    webSearchBackends: ["tavily", "exa", "you", "tinyfish", "wikipedia", "hackernews", "duckduckgo", "searxng"],
    searxngBaseUrl: "",
    tavilyApiKey: "",
    exaApiKey: "",
    youApiKey: "",
    tinyfishApiKey: "",
    gitToolCallLimit: 40,
    reasoningEnabled: true,
    thinkingLevel: "medium",
    taskMaxRounds: 0,
    taskMaxOutputTokens: 0,
    taskContinuationEnabled: true,
    taskContinuationMaxRounds: 20,
    taskContinuationMaxOutputTokens: 0,
    maxCostUsd: 0,
    costPerMillionInputUsd: 0,
    costPerMillionOutputUsd: 0,
    maxConcurrentTurns: 0,
    subagentMaxConcurrent: 2,
    subagentMaxDepth: 1,
    subagentOutputChars: 8_000,
    subagentResultChars: 1_500,
    subagentPatchChars: 16_000,
    subagentMaxSteps: 24,
    taskMaxRoundsHard: 0,
    taskMaxOutputTokensHard: 0,
    maxToolCallsHard: 0,
    skillPaths: [],
    uploadMaxBytes: 256 << 10,
    uploadMaxPerMessage: 10,
    uploadMaxPerConversation: 100,
    commitTrailer: "Assisted-by: AI Agent",
    fallbackCommitAuthorName: "Corvex",
    fallbackCommitAuthorEmail: "no.reply@corvex-agent.com",
    contextWindow: 131_072,
    maxInputTokens: 0,
    historyTokenBudget: 24_000,
    turnToolResultBytes: 256 << 10,
    // 0 表示完全由窗口与工具预算推导；固定 16K 会让 32K 窗口在 50% 就压缩。
    compactionReserveTokens: 0,
    compactionKeepRecentTokens: 20_000,
    summaryEnabled: true,
    followupsEnabled: true,
    followupsCount: 3,
    projectAgentsMd: true,
    projectAgentsMdMaxBytes: 32 << 10,
    contextInspectEnabled: true,
    contextInspectMaxItems: 80,
    contextInspectMaxPreviewChars: 2_048,
    submoduleAllowedHosts: [],
    submoduleHostTokens: "",
  },
  execution: {
    enabled: false,
    backend: "sandbox",
    sandbox: {
      runtime: "docker",
      image: "",
      socket: "",
      memory: "2g",
      cpus: 1,
      pidsLimit: 256,
      // 2 GiB：常见前端仓库全量 yarn/npm 安装的缓存与解压需要数 GiB，512 MiB 会 ENOSPC。
      tmpfsSizeMb: 2048,
      logMaxSizeMb: 4,
      logMaxFile: 2,
      // 默认 bridge：允许联网（装依赖等），但容器网络命名空间与宿主隔离。
      network: "bridge",
      readOnlyMounts: [],
      // 10 分钟：全量依赖安装 / 大型构建常超过 2 分钟，避免频繁 timeout。
      timeoutMs: 600_000,
      maxOutputBytes: 256 << 10,
    },
    local: {
      allowUnsafe: false,
      timeoutMs: 600_000,
      maxOutputBytes: 256 << 10,
    },
  },
};

/** 构造只含默认值的配置；存储路径固定落在用户家目录。 */
export function createDefaultConfig(): CorvexConfig {
  const config = structuredClone(defaults);
  config.storage.root = defaultStorageRoot;
  config.storage.database = defaultDatabasePath;
  return config;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/** 环境变量是唯一的启动覆盖来源；没有配置文件可读。 */
export function applyEnvOverrides(config: CorvexConfig): void {
  if (process.env.CORVEX_LISTEN) config.server.listen = process.env.CORVEX_LISTEN;
  if (process.env.CORVEX_GITLAB_BASE_URL) config.gitlab.baseUrl = process.env.CORVEX_GITLAB_BASE_URL;
  if (process.env.CORVEX_STORAGE_ROOT) config.storage.root = resolve(process.env.CORVEX_STORAGE_ROOT);
  if (process.env.CORVEX_DATABASE) config.storage.database = resolve(process.env.CORVEX_DATABASE);
  if (process.env.CORVEX_MODEL_BASE_URL) config.agent.baseUrl = process.env.CORVEX_MODEL_BASE_URL;
  if (process.env.CORVEX_MODEL_NAME) config.agent.model = process.env.CORVEX_MODEL_NAME;

  const execution = config.execution;
  if (process.env.CORVEX_EXECUTION_ENABLED !== undefined) {
    execution.enabled = process.env.CORVEX_EXECUTION_ENABLED === "true";
  }
  if (process.env.CORVEX_EXECUTION_BACKEND === "local" || process.env.CORVEX_EXECUTION_BACKEND === "sandbox") {
    execution.backend = process.env.CORVEX_EXECUTION_BACKEND;
  }
  if (process.env.CORVEX_EXECUTION_SANDBOX_IMAGE) execution.sandbox.image = process.env.CORVEX_EXECUTION_SANDBOX_IMAGE;
  if (process.env.CORVEX_EXECUTION_SANDBOX_SOCKET) execution.sandbox.socket = process.env.CORVEX_EXECUTION_SANDBOX_SOCKET;
  execution.sandbox.tmpfsSizeMb = envNumber(
    "CORVEX_EXECUTION_SANDBOX_TMPFS_SIZE_MB", execution.sandbox.tmpfsSizeMb,
  );
  execution.sandbox.logMaxSizeMb = envNumber(
    "CORVEX_EXECUTION_SANDBOX_LOG_MAX_SIZE_MB", execution.sandbox.logMaxSizeMb,
  );
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 把旧版 `./data` 下的数据一次性迁移到 `~/.corvex`。
 * 显式设置了存储环境变量时视为自建路径，不做迁移；目标已有数据库时也不覆盖。
 */
export async function migrateLegacyStorage(): Promise<{ migrated: boolean; from?: string }> {
  if (process.env.CORVEX_STORAGE_ROOT || process.env.CORVEX_DATABASE) return { migrated: false };
  return migrateStorage(defaultStorageRoot, defaultDatabasePath, process.cwd());
}

/** 可传入目标路径与工作目录，便于在临时目录里测试迁移逻辑。 */
export async function migrateStorage(
  storageRoot: string,
  databasePath: string,
  cwd: string,
): Promise<{ migrated: boolean; from?: string }> {
  if (await pathExists(databasePath)) return { migrated: false };
  const marker = join(storageRoot, ".migrated-from-legacy");
  if (await pathExists(marker)) return { migrated: false };

  const legacyRoot = resolve(cwd, "data/corvex");
  const legacyDatabase = resolve(cwd, "data/state/corvex.db");
  if (!await pathExists(legacyRoot) && !await pathExists(legacyDatabase)) return { migrated: false };

  await mkdir(storageRoot, { recursive: true, mode: 0o700 });
  await mkdir(dirname(databasePath), { recursive: true, mode: 0o700 });
  if (await pathExists(legacyRoot)) {
    await cp(legacyRoot, storageRoot, { recursive: true, force: false });
  }
  if (await pathExists(legacyDatabase)) {
    for (const suffix of ["", "-wal", "-shm"]) {
      const source = `${legacyDatabase}${suffix}`;
      if (await pathExists(source)) await cp(source, `${databasePath}${suffix}`, { force: false });
    }
  }
  await writeFile(marker, JSON.stringify({
    fromRoot: legacyRoot, fromDatabase: legacyDatabase, at: new Date().toISOString(),
  }), "utf8");
  return { migrated: true, from: legacyRoot };
}

function validHttpUrl(value: string, allowCredentials = false): boolean {
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      url.hostname !== "" &&
      (allowCredentials || (!url.username && !url.password && !url.search && !url.hash))
    );
  } catch {
    return false;
  }
}

function validBlockedWebHost(value: string): boolean {
  if (!value || value !== value.trim() || value.includes("*") || value.includes(":") || isIP(value) !== 0) {
    return false;
  }
  try {
    const url = new URL(`https://${value}`);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    return (
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      hostname.split(".").length >= 2 &&
      hostname.length <= 253 &&
      hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    );
  } catch {
    return false;
  }
}

export function validateConfig(config: CorvexConfig): void {
  const problems: string[] = [];
  if (!config.server.listen.trim()) problems.push("server.listen is required");
  if (config.server.readTimeout <= 0 || config.server.shutdownTimeout <= 0) {
    problems.push("server timeouts must be positive");
  }
  // 凭据可以在运维台设置；两者必须同时设置或同时留空。
  const operationsUsername = config.operations.username.trim();
  const operationsPassword = config.operations.password;
  if (Boolean(operationsUsername) !== Boolean(operationsPassword)) {
    problems.push("both operations username and password must be set together");
  }
  if (operationsUsername || operationsPassword) {
    const operationsCredentials = operationsUsername + operationsPassword;
    const hasControlCharacters = [...operationsCredentials].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
    if (operationsUsername.includes(":") || hasControlCharacters) {
      problems.push("operations console credentials contain invalid characters");
    }
  }
  // GitLab 地址可以通过运维台设置写入 SQLite，因此配置文件/环境变量里可以为空；
  // 一旦填写就必须合法，避免把明显错误的地址带进运行时。
  if (config.gitlab.baseUrl && !validHttpUrl(config.gitlab.baseUrl)) {
    problems.push("gitlab.base_url must be a valid HTTP(S) URL");
  }
  if (config.gitlab.oauthRedirectUri && !validHttpUrl(config.gitlab.oauthRedirectUri)) {
    problems.push("gitlab.oauth_redirect_uri must be a valid HTTP(S) URL");
  }
  if (
    Boolean(config.gitlab.oauthClientId) !== Boolean(config.gitlab.oauthClientSecret) ||
    Boolean(config.gitlab.oauthClientId) !== Boolean(config.gitlab.oauthRedirectUri)
  ) {
    problems.push("GitLab OAuth requires client ID, client secret and redirect URI together");
  }
  // GitLab 令牌可以在运维台设置写入 SQLite，启动时不要求环境变量或配置文件提供；
  // 未配置时 API 调用会明确报错。
  if (!config.storage.root.trim()) problems.push("storage.root is required");
  if (!config.storage.database.trim()) problems.push("storage.database is required");
  if (config.storage.retentionDays < 1 || config.storage.retentionDays > 36_500) {
    problems.push("storage.retention_days must be between 1 and 36500");
  }
  if (config.storage.auditRetentionDays < 1 || config.storage.auditRetentionDays > 36_500) {
    problems.push("storage.audit_retention_days must be between 1 and 36500");
  }
  if (config.storage.conversationWorkspaceTtlMinutes < 1 || config.storage.conversationWorkspaceTtlMinutes > 14_400) {
    problems.push("storage.conversation_workspace_ttl_minutes must be between 1 and 14400");
  }
  if (config.storage.conversationWorkspaceMax < 1 || config.storage.conversationWorkspaceMax > 200) {
    problems.push("storage.conversation_workspace_max must be between 1 and 200");
  }
  if (config.storage.conversationWorkspaceMaxMb < 64 || config.storage.conversationWorkspaceMaxMb > 20_480) {
    problems.push("storage.conversation_workspace_max_mb must be between 64 and 20480");
  }
  if (config.agent.webBlockedHosts.length > 100) {
    problems.push("agent.web_blocked_hosts must contain no more than 100 hostnames");
  }
  if (config.agent.webBlockedHosts.some((host) => !validBlockedWebHost(host))) {
    problems.push("agent.web_blocked_hosts must contain DNS hostnames without wildcards, ports, or paths");
  }
  const allowedSubmoduleHosts = config.agent.submoduleAllowedHosts ?? [];
  if (allowedSubmoduleHosts.length > 50 ||
      allowedSubmoduleHosts.some((host) => !normalizeAllowedOrigin(host))) {
    problems.push("agent.submodule_allowed_hosts must contain at most 50 valid host[:port] or http(s) origins");
  }
  try {
    parseSubmoduleHostTokens(config.agent.submoduleHostTokens ?? "");
  } catch (error) {
    problems.push(`agent.submodule_host_tokens: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (config.agent.webSearchMaxQueries < 1 || config.agent.webSearchMaxQueries > 50) {
    problems.push("agent.web_search_max_queries must be between 1 and 50");
  }
  if (config.agent.gitToolCallLimit < 0 || config.agent.gitToolCallLimit > 200) {
    problems.push("agent.git_tool_call_limit must be between 0 and 200");
  }
  // 执行环境：安全边界配置，fail-closed。开发模式由环境变量显式声明。
  const execution = config.execution;
  const devMode = process.env.CORVEX_DEV === "1" || process.env.NODE_ENV === "development";
  if (execution?.enabled) {
    if (execution.backend === "local" && !devMode) {
      problems.push("execution.backend=local is only allowed in development (set CORVEX_DEV=1); use sandbox in production");
    }
    if (execution.backend === "local" && !execution.local.allowUnsafe) {
      problems.push("execution.local.allow_unsafe must be true to enable the local backend");
    }
    if (execution.backend === "sandbox") {
      if (!execution.sandbox.image.trim()) problems.push("execution.sandbox.image is required when backend=sandbox");
      if (!execution.sandbox.socket.trim()) problems.push("execution.sandbox.socket is required when backend=sandbox");
      if (execution.sandbox.cpus <= 0) problems.push("execution.sandbox.cpus must be positive");
      if (execution.sandbox.pidsLimit < 1) problems.push("execution.sandbox.pids_limit must be at least 1");
      if (execution.sandbox.tmpfsSizeMb < 16 || execution.sandbox.tmpfsSizeMb > 4096) {
        problems.push("execution.sandbox.tmpfs_size_mb must be between 16 and 4096");
      }
      if (execution.sandbox.logMaxSizeMb < 1 || execution.sandbox.logMaxSizeMb > 1024) {
        problems.push("execution.sandbox.log_max_size_mb must be between 1 and 1024");
      }
      if (!Number.isInteger(execution.sandbox.logMaxFile) || execution.sandbox.logMaxFile < 1 || execution.sandbox.logMaxFile > 100) {
        problems.push("execution.sandbox.log_max_file must be an integer between 1 and 100");
      }
    }
    const limits = execution.backend === "sandbox" ? execution.sandbox : execution.local;
    if (limits.timeoutMs < 1 || limits.timeoutMs > 3_600_000) {
      problems.push(`execution.${execution.backend}.timeout must be between 1ms and 1h`);
    }
    if (limits.maxOutputBytes < 1 || limits.maxOutputBytes > 64 << 20) {
      problems.push(`execution.${execution.backend}.max_output_bytes must be between 1 and 64 MiB`);
    }
  }
  // 模型名、Base URL 与 API Key 可以在运维台运行时配置（或由环境变量提供），
  // 因此配置文件不再强制要求它们；但一旦配置就必须合法。
  if (config.agent.baseUrl && !validHttpUrl(config.agent.baseUrl)) {
    problems.push("agent.base_url must be a valid HTTP(S) URL without credentials");
  }
  if (config.agent.requestTimeout <= 0 || config.agent.requestTimeout > 3_600_000) {
    problems.push("agent.request_timeout must be between 1ms and 1h");
  }
  if (config.agent.overflowRetryAttempts !== undefined &&
    (config.agent.overflowRetryAttempts < 0 || config.agent.overflowRetryAttempts > 3)) {
    problems.push("agent.overflow_retry_attempts must be between 0 and 3");
  }
  if (config.agent.llmRetryMaxAttempts !== undefined &&
    (config.agent.llmRetryMaxAttempts < 0 || config.agent.llmRetryMaxAttempts > 10)) {
    problems.push("agent.llm_retry_max_attempts must be between 0 and 10");
  }
  if (config.agent.llmRetryBaseDelayMs !== undefined &&
    (config.agent.llmRetryBaseDelayMs < 0 || config.agent.llmRetryBaseDelayMs > 600_000)) {
    problems.push("agent.llm_retry_base_delay_ms must be between 0 and 600000");
  }
  if (config.agent.llmRetryMaxDelayMs !== undefined &&
    (config.agent.llmRetryMaxDelayMs < 0 || config.agent.llmRetryMaxDelayMs > 600_000)) {
    problems.push("agent.llm_retry_max_delay_ms must be between 0 and 600000");
  }
  if (config.agent.sessionTimeout <= 0 || config.agent.sessionTimeout > 86_400_000) {
    problems.push("agent.session_timeout must be between 1ms and 1 day");
  }
  if (config.agent.sessionMaxWallTime !== undefined &&
    (config.agent.sessionMaxWallTime < 0 || config.agent.sessionMaxWallTime > 7 * 86_400_000)) {
    problems.push("agent.session_max_wall_time must be between 0 and 7 days");
  }
  // 输出上限没有固定天花板；只要求为正且小于上下文窗口，否则输入预算会被挤空。
  if (config.agent.maxOutputTokens <= 0 || config.agent.maxOutputTokens >= config.agent.contextWindow) {
    problems.push("agent.max_output_tokens must be positive and less than context_window");
  }
  if (config.agent.taskMaxRounds < 0 || config.agent.taskMaxRounds > 10_000) {
    problems.push("agent.task_max_rounds must be between 0 and 10000");
  }
  if (config.agent.taskMaxOutputTokens < 0 || config.agent.taskMaxOutputTokens > 100_000_000) {
    problems.push("agent.task_max_output_tokens must be between 0 and 100000000");
  }
  if (config.agent.taskContinuationMaxRounds < 0 || config.agent.taskContinuationMaxRounds > 1_000) {
    problems.push("agent.task_continuation_max_rounds must be between 0 and 1000");
  }
  if (config.agent.taskContinuationMaxOutputTokens < 0 ||
    config.agent.taskContinuationMaxOutputTokens > 1_000_000_000) {
    problems.push("agent.task_continuation_max_output_tokens must be between 0 and 1000000000");
  }
  if (config.agent.taskMaxRoundsHard !== undefined &&
    (config.agent.taskMaxRoundsHard < 0 || config.agent.taskMaxRoundsHard > 10_000)) {
    problems.push("agent.task_max_rounds_hard must be between 0 and 10000");
  }
  if (config.agent.taskMaxOutputTokensHard !== undefined &&
    (config.agent.taskMaxOutputTokensHard < 0 || config.agent.taskMaxOutputTokensHard > 100_000_000)) {
    problems.push("agent.task_max_output_tokens_hard must be between 0 and 100000000");
  }
  if (config.agent.maxToolCallsHard !== undefined &&
    (config.agent.maxToolCallsHard < 0 || config.agent.maxToolCallsHard > 10_000)) {
    problems.push("agent.max_tool_calls_hard must be between 0 and 10000");
  }
  if (config.agent.dailyTokenBudget < 0 || config.agent.dailyTokenBudget > 1_000_000_000) {
    problems.push("agent.daily_token_budget must be between 0 and 1000000000");
  }
  if (config.agent.followupsCount < 1 || config.agent.followupsCount > 5) {
    problems.push("agent.followups_count must be between 1 and 5");
  }
  if (config.agent.contextWindow < 1_024 || config.agent.contextWindow > 10_000_000) {
    problems.push("agent.context_window must be between 1024 and 10000000");
  }
  if (config.agent.maxInputTokens < 0 || config.agent.maxInputTokens >= config.agent.contextWindow) {
    problems.push("agent.max_input_tokens must be 0 or less than agent.context_window");
  }
  if (config.agent.historyTokenBudget < 0 || config.agent.historyTokenBudget > config.agent.contextWindow) {
    problems.push("agent.history_token_budget must be between 0 and agent.context_window");
  }
  if (config.agent.turnToolResultBytes < 0 || config.agent.turnToolResultBytes > 64 << 20) {
    problems.push("agent.turn_tool_result_bytes must be between 0 and 64 MiB");
  }
  if (
    config.agent.compactionReserveTokens < 0 ||
    config.agent.compactionReserveTokens >= config.agent.contextWindow
  ) {
    problems.push("agent.compaction_reserve_tokens must be 0 or less than agent.context_window");
  }
  if (
    config.agent.compactionKeepRecentTokens < 0 ||
    config.agent.compactionKeepRecentTokens > config.agent.contextWindow
  ) {
    problems.push("agent.compaction_keep_recent_tokens must be between 0 and agent.context_window");
  }
  if (config.agent.contextInspectMaxItems < 1 || config.agent.contextInspectMaxItems > 500) {
    problems.push("agent.context_inspect_max_items must be between 1 and 500");
  }
  if (config.agent.contextInspectMaxPreviewChars < 128 || config.agent.contextInspectMaxPreviewChars > 16_384) {
    problems.push("agent.context_inspect_max_preview_chars must be between 128 and 16384");
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
}

/** 构造运行时配置：默认值 + 环境变量覆盖，永远不会读取配置文件。 */
export async function loadConfig(): Promise<CorvexConfig> {
  const config = createDefaultConfig();
  applyEnvOverrides(config);
  validateConfig(config);
  await mkdir(config.storage.root, { recursive: true, mode: 0o700 });
  await mkdir(dirname(config.storage.database), { recursive: true, mode: 0o700 });
  await mkdir(join(config.storage.root, "mirrors"), { recursive: true, mode: 0o700 });
  await mkdir(join(config.storage.root, "workspaces"), { recursive: true, mode: 0o700 });
  return config;
}
