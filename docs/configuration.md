# Configuration reference

Corvex has **no configuration file**. Configuration comes from two places:

1. **SQLite (the source of truth)** — runtime settings, model providers and keys, GitLab OAuth credentials and the execution environment are stored in the database and edited in the console (the `/setup` page on a fresh install, then **Settings**). The Server reapplies saved settings at startup, and changes to runtime settings apply to subsequent turns immediately.
2. **Environment variables (startup overrides)** — a small set of bootstrap values can be set in the process environment or loaded from a dotenv-style file with `--env <path>`. Variables already set in the process take precedence over the file. Relative paths are resolved from the working directory.

Defaults: storage root `~/.corvex`, database `~/.corvex/state/corvex.db`, listener `0.0.0.0:8080`. No GitLab PAT, OAuth credentials or model API key are required at startup: OAuth is entered on `/setup`, and providers are added under **Settings → Model**.

The CLI is `corvex [--env path] [server|backup|storage cleanup|context-report]`. There is no `init`, `check-config`, `--config` or `--for`; [`GET /api/ops/settings`](./http-api.md) reports `configPath: null` because no file is read. For example:

```sh
pnpm start -- --env .env
```

## Migrating legacy storage

An older installation stored data in `./data/corvex` and `./data/state/corvex.db`. Once at CLI startup, Corvex copies these to `~/.corvex` (and writes a `.migrated-from-legacy` marker). Migration is skipped when `CORVEX_STORAGE_ROOT` or `CORVEX_DATABASE` is set, when the target database already exists, or when the marker is present. Existing target data is never overwritten. Docker Compose sets both storage variables explicitly, so the migration is skipped and data stays in the `corvex-data` volume.

## Startup environment variables

These are the only file/environment-only values; everything else is a runtime setting in SQLite.

| Variable | Default | Purpose |
|---|---|---|
| `CORVEX_LISTEN` | `0.0.0.0:8080` | TCP address for the HTTP server. |
| `CORVEX_STORAGE_ROOT` | `~/.corvex` | Root for project mirrors, conversation worktrees, skills and uploads. Setting it skips legacy migration. |
| `CORVEX_DATABASE` | `~/.corvex/state/corvex.db` | SQLite database path. Setting it skips legacy migration. |
| `CORVEX_GITLAB_BASE_URL` | — | Startup fallback for the GitLab instance root; the value saved in the console takes precedence. |
| `CORVEX_MODEL_BASE_URL` | `https://api.openai.com/v1` | Fallback OpenAI-compatible API root, appended with `/chat/completions`; normally managed per provider in the console. |
| `CORVEX_MODEL_NAME` | — | Fallback model name while the model catalog is empty. |
| `CORVEX_EXECUTION_ENABLED` | `false` | Set to `true` to allow the execution backend. |
| `CORVEX_EXECUTION_BACKEND` | `sandbox` | `sandbox` or development-only `local`. |
| `CORVEX_EXECUTION_SANDBOX_IMAGE` | — | Sandbox container image (required when execution is enabled with the sandbox backend). |
| `CORVEX_EXECUTION_SANDBOX_SOCKET` | — | Container runtime socket (required for the sandbox backend). |
| `CORVEX_EXECUTION_SANDBOX_TMPFS_SIZE_MB` | `2048` | Session-scoped `/tmp` size guard (16–4096 MiB). |
| `CORVEX_EXECUTION_SANDBOX_LOG_MAX_SIZE_MB` | `4` | Docker json-file log rotation size (1–1024 MiB). |

Compose also reads deployment-only variables such as `CORVEX_IMAGE_TAG`, `CORVEX_MEM_LIMIT`, `CORVEX_CPUS`, and `CORVEX_PIDS_LIMIT`; see [Runtime and operations](./operations). HTTP header-read and graceful-shutdown timeouts use built-in defaults (5s and 30s); they have no override.

## GitLab and authentication

The console at `/ops` uses GitLab OAuth2 login. Every user signs in with their own GitLab account and Corvex uses that user's encrypted token for console API calls and conversations. On first visit, unauthenticated requests redirect to `/setup`, where you enter the GitLab instance URL plus the OAuth application's client ID, secret and callback URL (for example `https://corvex.example.com/auth/gitlab/callback`). All three OAuth fields are required together, are stored in SQLite, and can later be edited under **Settings → GitLab configuration**; secret fields are never returned by the API and a blank field keeps the saved value. No environment variables are needed for OAuth.

There are no shared GitLab read/write token settings: every GitLab API and Git network operation uses the signed-in user's OAuth token. Project search is limited to projects visible to that token, so there is no static allowlist to maintain. Users can also keep personal model providers under `#/settings`; these never affect other users.

Clone and web URLs are derived from the effective GitLab base URL plus each project's `path_with_namespace`; GitLab's own `http_url_to_repo` and `web_url` values are ignored because they follow the instance `external_url` and may point at an address Corvex cannot reach. The Git manager still requires the resulting URL to match the configured scheme and host.

## Storage

Storage root defaults to `~/.corvex` and the SQLite database to `~/.corvex/state/corvex.db`; override them with `CORVEX_STORAGE_ROOT` / `CORVEX_DATABASE` before startup. Corvex creates the database parent directory, mirror directory, and workspace directory at startup; the process must have write access. Back up the database and Git storage separately (see [Operations](./operations)).

Retention and workspace caching are runtime settings in SQLite:

| Setting | Default | Limits | Description |
|---|---:|---|---|
| `storage_retention_days` | `90` | 1–36,500 | Retention for terminal conversation turns, their trace and execution records, cleanup logs and daily token usage. |
| `storage_audit_retention_days` | `365` | 1–36,500 | Retention for audit records. |
| `conversation_workspace_ttl_minutes` | `60` | 1–14,400 | Idle time after which a conversation worktree may be released. |
| `conversation_workspace_max` | `8` | 1–200 | Maximum number of cached conversation worktrees (least-recently-used first). |
| `conversation_workspace_max_mb` | `2048` | 64–20,480 | Size limit for one conversation worktree (MiB). After a turn that ran commands, Corvex scans the worktree and warns if it exceeds the limit; files are never deleted automatically. |

Worktree eviction never touches a conversation with a queued or running turn; an evicted idle worktree is rebuilt on the next turn from the saved conversation ref. One-off scheduled tasks whose trigger was missed during downtime are marked `missed` by default rather than replayed; this behavior has no override.

## Agent, model and context budgets

Settings → Model manages model providers: each provider stores a name, Base URL and API key, and lists its own models with a context window and max output tokens. Exactly one model is active globally: the first model added is activated automatically, and choosing another applies it to subsequent turns without a restart. Every assistant reply records the model that produced it. The active model supplies the name, connection URL, key, window and output cap; the `CORVEX_MODEL_*` variables are fallbacks while the catalog is empty. The API key is never returned by the API or written to audit logs; leaving its password field empty keeps the saved value. Protect the SQLite file and its backups because they contain the key. Upgrading from an older version migrates stored `model` / `model_base_url` / `model_api_key` runtime overrides into a provider automatically, and splits the previous single-table model list into providers and models.

Each user also has a personal **Settings** page (`#/settings`) backed by `/api/ops/me/model-providers`. Shared system providers are read-only there and carry a **System** badge; a user can create and edit only their own providers and models. Activating a personal model writes that user's selection, never the global active model. Both the admin and user model managers offer connection tests that never echo the API key.

The branch snapshot captured per turn only guards against stale turns; unpublished local changes are based on a separate sync baseline that advances after a successful publish to the conversation's target branch, so publishing clears the Changes list and allows another commit/publish in the same turn without a rebase. Pi sessions do not expose built-in shell, edit, or write tools. Repository reads use bounded `read_file`, `tree` (4 levels / 300 nodes / 24 KiB, no symlinks), `glob` (bounded file-name patterns) and `git_grep`/`search_text` tools; `search_text` is literal by default with an opt-in bounded `regex` mode; passing `context` (0–5) adds a numbered code frame around each match (matching line marked with `>`, each line capped at 400 characters and all frames at 64 KiB in total) so surrounding code is visible without a follow-up `read_file`. Mutations use the bounded `write_file`, `edit_file`, `delete_file`, `move_file` and `copy_file` tools, all confined to the conversation worktree. Worktree files are addressed with repository-relative paths; absolute paths are accepted only for trusted Skill roots. `web_fetch`, when enabled, can request HTTPS pages, JSON APIs, plain text and XML from public DNS hosts, revalidates redirects, rejects private/reserved IPs and configured blocked hosts, validates JSON before returning it pretty-printed, and treats all response content as untrusted model input. `web_download`, enabled with the same switch, writes HTTPS binary or large files (up to 16 MiB) into `.corvex/downloads/` inside the conversation worktree; it uses the same SSRF guards and DNS pinning, refuses executable/installer extensions, never overwrites repository files, and treats downloaded bytes as untrusted data. Web page fetches time out after 10s, while archive and file downloads use 2m; timeout errors name the duration explicitly (for example `web request timed out after 2m`). `web_search`, also enabled by default, tries the configured backends in health-score order (Tavily, Exa and You.com work keyless; TinyFish's TinySearch needs `X-API-Key`; SearXNG needs a self-hosted base URL); it returns capped titles, URLs and snippets, filters result links through the same URL validation, turns a 429 into a readable notice, and is limited to a configurable number of calls per turn. Keyless access is rate-limited and query text leaves the server, so disable it in the ops console when that is not acceptable.

Context budgets defend against provider `context length exceeded` errors: Corvex trims history and caps tool output before a request leaves the process, and makes one more aggressive retry without history if the provider still reports an overflow. Tool results are hard-truncated per call and per assistant round before they enter session history; the compaction reserve is derived from that same bound. The folding engine is described separately in [Context management](./context.md). Time values in the console are entered in seconds and stored in milliseconds; each field shows its effective value when the runtime adjusted it (for example `max_input_tokens` is derived from the context window, the tool-result checkpoint is clamped to four tool-output rounds, and the compaction reserve is raised to its safe floor), so an entered value may intentionally differ from what the process uses.

## Runtime settings

Tunable settings are edited in the console **Settings** page and stored in the SQLite `runtime_settings` table (with `updated_at` and `updated_by`). The console submits the complete editable set on save, so the database is the only source afterwards; there is no "restore to config file" action. The Server records changes in `audit_events` (`update_settings`, actor = console username) and reapplies stored settings at startup, so a restart never silently reverts the values shown in the console. In the admin console, context-related keys are grouped under **Context governance**; see [Context management](./context.md).

| Key | Type / limits | Description |
|---|---|---|
| `response_language` | `en` \| `zh-CN` | Reply language. |
| `auto_context_tune` | Boolean | Lower the effective context window for the current session's overflow retry. |
| `agent_overflow_retry_attempts` | 0–3 | Context-overflow retries with a smaller window; each re-injects recent history, the rolling summary and tool evidence. |
| `max_input_tokens` | 0–10,000,000 | Hard input cap; `0` derives it from the context window. |
| `history_token_budget` | 0–10,000,000 | Token budget for earlier turns re-injected into a request. |
| `turn_tool_result_bytes` | 0–64 MiB | Soft checkpoint for cumulative tool output within a turn. |
| `compaction_reserve_tokens` | 0–10,000,000 | Tokens reserved for SDK compaction output. |
| `compaction_keep_recent_tokens` | 0–10,000,000 | Recent tokens kept verbatim through compaction. |
| `daily_token_budget` | 0–1,000,000,000 | UTC-day token budget; `0` disables it. |
| `summary_enabled` | Boolean | Rolling summary for trimmed history. |
| `project_agents_md` | Boolean | Load the pinned worktree's root `AGENTS.md` as project guidance. |
| `project_agents_md_max_bytes` | 1,024–262,144 | Byte budget for injected project guidance. |
| `web_enabled` | Boolean | Enable the read-only `web_fetch` tool. |
| `web_blocked_hosts` | List of hostnames | Additional exact hosts to block (and their subdomains). |
| `web_search_enabled` | Boolean | Enable `web_search` through the configured free backends (keyless by default, optional keys; queries leave the server for the selected engine). |
| `web_search_max_queries` | Number | Max `web_search` calls per turn (1–50). |
| `git_tool_call_limit` | 0–200 | Max Git tool calls per turn (failed calls count too); `0` disables the limit. |
| `agent_submodule_allowed_hosts` | List of origins | Extra read-only submodule origins (e.g. `http://192.168.0.10:8080`); same-origin GitLab is always allowed. |
| `agent_submodule_host_tokens` | Secret JSON object | Maps an allowed origin to a dedicated read-only token; the signed-in user's GitLab token is never sent to other hosts. |
| `reasoning_enabled` | Boolean | Let the model reason between tool calls; default on. |
| `agent_request_timeout` | 1–3,600 seconds | Model request timeout; entered in seconds, stored in milliseconds. |
| `agent_session_timeout` | 1–86,400 seconds | Session idle timeout; resets on model activity. Entered in seconds, stored in milliseconds. |
| `agent_session_max_wall_time` | 0–604,800 seconds | Hard wall-clock limit for one turn; `0` disables it. Entered in seconds, stored in milliseconds. |
| `agent_response_stall_timeout` | 0–3,600 seconds | Abort a turn when the model produces no output (headers, text or tool calls) for this long; the console shows a waiting notice while idle. `0` disables the watchdog. Default `180`. |
| `task_max_rounds_hard` | 0–10,000 | Stop the turn when model calls reach this limit; `0` disables it. |
| `task_max_output_tokens_hard` | 0–100,000,000 | Stop the turn when output tokens reach this limit; `0` disables it. |
| `max_tool_calls_hard` | 0–10,000 | Stop the turn after this many tool calls; `0` disables it. |
| `subagent_max_concurrent` | 0–100 | Max concurrent subagents per turn; `0` disables delegation. |
| `subagent_max_depth` | 1–5 | Maximum delegation depth; `1` prevents subagents from spawning further subagents. |
| `subagent_output_chars` | 100–200,000 | Final subagent report returned to the parent model, in characters. |
| `subagent_result_chars` | 100–50,000 | Result preview shown on the conversation card, in characters. |
| `subagent_patch_chars` | 100–500,000 | Unified diff returned by write-capable subagents, in characters. |
| `subagent_max_steps` | 1–200 | Maximum live activity steps kept per subagent card. |
| `skill_paths` | List of paths | Trusted Skill roots, read at the next session creation. |
| `web_search_backends` | List of backend ids | `tavily`, `exa`, `you`, `tinyfish`, `wikipedia`, `hackernews`, `duckduckgo`, `searxng`. Actual order is a composite score of source quality, success rate and latency; rate-limited backends cool down. |
| `tavily_api_key` | String (secret, ≤200) | Optional Tavily key; empty uses the free keyless allowance. Never echoed back. |
| `exa_api_key` | String (secret, ≤200) | Optional Exa key; empty uses the keyless MCP endpoint. Never echoed back. |
| `you_api_key` | String (secret, ≤200) | Optional You.com key; empty uses the keyless free MCP profile. Never echoed back. |
| `tinyfish_api_key` | String (secret, ≤200) | TinyFish API key; without it the TinySearch backend is skipped. Free up to 12,000 requests/day. Never echoed back. |
| `searxng_base_url` | HTTP(S) URL | Self-hosted SearXNG root with JSON format enabled; empty skips the backend. |
| `agent_commit_trailer` | String (≤200) | Trailer appended to every conversation commit; empty disables it. Default `Assisted-by: AI Agent`. Conversation authors are always the signed-in users, never the Agent. |
| `fallback_commit_author_name` | String (≤120) | Commit author name used only when a conversation has no identifiable owner. Default `Corvex`. |
| `fallback_commit_author_email` | Email (≤200) | Commit author email used only when a conversation has no identifiable owner. Default `no.reply@corvex-agent.com`. |
| `gitlab_base_url` | HTTP(S) URL | GitLab instance root (effective value shown in Settings). |
| `gitlab_oauth_client_id` | String | OAuth client ID. |
| `gitlab_oauth_client_secret` | String | OAuth client secret; blank keeps the saved value. |
| `gitlab_oauth_redirect_uri` | HTTP(S) URL | OAuth callback URL. |
| `storage_retention_days` | 1–36,500 | Retention for terminal turns, trace and usage records. |
| `storage_audit_retention_days` | 1–36,500 | Retention for audit records. |
| `conversation_workspace_ttl_minutes` | 1–14,400 | Idle worktree TTL. |
| `conversation_workspace_max` | 1–200 | Cached worktree limit. |
| `conversation_workspace_max_mb` | 64–20,480 | Per-conversation worktree size limit (MiB). Commands never delete files; a warning is recorded and shown in the conversation and Storage page. |

Older stored overrides (`model`, `model_base_url`, `model_api_key`, `context_window`, `max_output_tokens`) are read for upgrade compatibility but hidden from the console. The active model and response language are read on every request and turn, so changes need no restart. There are no event, review, fix or issue-specific runtime setting keys.

## Execution environment

Execution config is **not** part of `runtime_settings`: it lives in the SQLite `execution_config` table and is edited by administrators at **Settings → Execution**. It controls whether `run_command` is registered, the backend (`sandbox` or development-only `local`), container runtime/image/socket, resource and output limits (including `tmpfs_size_mb`, which bounds the session-scoped `/tmp` directory and its 16–4096 MiB guard, and `log_max_size_mb` / `log_max_file`, which cap Docker json-file logs so a command printing far more than the captured budget cannot fill the host disk). Commands run through `bash -o pipefail`, so the sandbox image must provide bash and a pipe failure fails the whole command. `/workspace`, `/tmp` (per conversation) and `/corvex-cache` (per project) persist across commands; other container paths are recreated each time. A non-zero exit marks the tool as failed. The admin API validates the whole payload fail-closed and applies it to subsequent turns immediately; the `CORVEX_EXECUTION_*` variables above only seed startup defaults before the first save. See [execution-design.md](https://github.com/axetroy/Corvex/blob/main/execution-design.md) for the binding design.
