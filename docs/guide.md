# Getting started

Corvex is a self-hosted agent for GitLab repositories. It runs as a single process:

- **Server** serves the operations console, authenticates each user through GitLab OAuth2, exposes the HTTP API and health endpoints, and executes conversation turns inline.
- **ConversationRunner** pins the branch head SHA at the start of each turn, reuses that conversation's detached Git worktree, runs one Pi SDK session, streams its output to the console, and persists the trajectory and final reply.

Persistent conversations are the only execution path. Once the service is running, continue with [Using the console](./console) and [What the agent can do](./capabilities); for design details see [Architecture](./architecture) and [Configuration reference](./configuration).

## Requirements

- Node.js 26.12.1 and pnpm 12.4.1 to run from source. Install the locked dependencies with `pnpm install --frozen-lockfile`.
- A GitLab instance and an OAuth2 application so users can sign in to the console. Each user only sees projects visible to their own GitLab account.
- GitLab OAuth2 credentials for console sign-in. All GitLab API and Git network operations run as the signed-in user, using that user's token; the service has no shared PAT.
- The `git` executable on the Server host. The supplied Docker image includes it.
- An OpenAI-compatible Chat Completions endpoint and an API key for a provider that needs one. Pi SDK provides the agent runtime; model providers and keys are managed in the console.
- Persistent writable storage for the SQLite database, Git mirrors and conversation worktrees. Keep it across restarts.
- No inbound webhook URL is needed.

## 1. Prepare storage and secrets

Build the application:

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Corvex has no configuration file and no `init` step. Storage defaults to `~/.corvex`, the SQLite database to `~/.corvex/state/corvex.db`, and the listener to `0.0.0.0:8080`. A small set of `CORVEX_*` environment variables can override these startup values; `--env <path>` loads them from a dotenv file (relative paths resolve from the working directory, and variables already in the process environment win):

```sh
# Optional startup overrides; effective values saved in the console take precedence.
# CORVEX_LISTEN=0.0.0.0:8080
# CORVEX_STORAGE_ROOT=/var/lib/corvex
# CORVEX_DATABASE=/var/lib/corvex/state/corvex.db
# CORVEX_GITLAB_BASE_URL=https://gitlab.example.com

pnpm start -- --env .env
```

Everything else — model providers and keys, GitLab OAuth, budgets, tool switches and retention — is stored in SQLite and edited in the console. No GitLab PAT, OAuth credentials or model API key are required at startup. GitLab access is always performed with the token of the user signed in to the console, so permissions are exactly that user's GitLab permissions. Refer to the [configuration reference](./configuration) for every setting and its limits.

> **Migrating an older install:** data under `./data/corvex` and `./data/state/corvex.db` is copied to `~/.corvex` once at CLI startup, guarded by the `.migrated-from-legacy` marker. Setting `CORVEX_STORAGE_ROOT` or `CORVEX_DATABASE` skips the migration so you can manage paths yourself.

## 2. Start the server

```sh
pnpm start
```

With no subcommand the CLI starts the single Server process (`pnpm start -- server` is equivalent). It serves HTTP and runs conversations inline in the same process. The default listener is `0.0.0.0:8080`. Put it behind HTTPS when exposing it to users; do not expose the service directly to an untrusted network without appropriate network controls.

## 3. Sign in and configure GitLab OAuth

Open the console at `/ops`. On a fresh installation it redirects to `/setup`, where you enter the GitLab instance URL plus the OAuth application's client ID, client secret and callback URL. These values are stored in SQLite, not in environment variables, and can later be edited in the admin **Settings** page. The callback URL must point back to the console (for example `https://corvex.example.com/auth/gitlab/callback`).

After setup, sign in with **GitLab OAuth2**. Corvex stores each user's encrypted token in SQLite and uses it for that user's console API calls. The project picker lists only projects visible to the signed-in user, so there is no static project allowlist to maintain.

## 4. Start a conversation

The console opens on **Conversations**. Use the repository and branch pickers to start one: search projects by full path, then pick a branch. The server resolves and pins that branch's head SHA when a message is queued. The full workspace tour, composer and skills are covered in [Using the console](./console).

## 5. Enable a model

Open **Settings → Model** (admin) to add a provider with its Base URL and API key, then add a model with its context window and max output tokens. The first model added is activated automatically; choosing another applies it to subsequent turns without a restart. Corvex sends requests to the provider's `/chat/completions` endpoint. The API key is never returned by the API or written to audit logs; leaving its password field empty keeps the saved value.

Every user also has a personal **Settings** page (`#/settings`) to add their own providers and models alongside the shared system ones (marked **System**, read-only). Activating a model there changes only that user's conversations.

## Deferred features

Webhook-driven task events (`review`, `chat`, `explain`, `fix`, `implement`) have been removed in full. They are recorded in [ROADMAP.zh_CN.md](https://github.com/axetroy/Corvex/blob/main/ROADMAP.zh_CN.md) as deferred work; the slash-command suggestions in the composer are turn-local instructions, not those event commands.

## Next steps

- Read [Using the console](./console) for the workspace tour and daily interactions.
- Read [What the agent can do](./capabilities) for tools and write boundaries.
- Review every option in the [Configuration reference](./configuration).
- Follow the [Deployment guide](./deployment) to install with npm, Docker/Compose or source, and [Runtime and operations](./operations) for health checks, backups, retention and troubleshooting.