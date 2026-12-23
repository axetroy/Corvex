# Runtime and operations

## Runtime requirements

- Use Node.js 26.12.1 and pnpm 12.30.1 to build or run from source. `pnpm install --frozen-lockfile` installs the locked dependencies.
- The Server needs outbound access to the configured GitLab API, outbound HTTPS access to the model API, and the `git` executable for conversation worktrees. No inbound webhook URL is required. The supplied Docker image installs Git.
- SQLite and Git data need persistent, writable storage. Avoid ephemeral container filesystems. Since Corvex uses SQLite WAL mode, use a local filesystem/volume with reliable SQLite locking rather than assuming arbitrary network filesystems are suitable.
- Keep system time synchronized. Daily model budget accounting uses UTC.

SQLite is embedded through Node's built-in `node:sqlite` module; the application does not require a native addon or separate SQLite service. All configuration lives in SQLite (runtime settings, model providers, GitLab OAuth and execution config) or in `CORVEX_*` environment variables; there is no config file. Build the TypeScript application and start the single Server process (HTTP and inline conversation turns):

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start
```

The full CLI is `corvex [--env path] [server|backup|storage cleanup|context-report]`: no subcommand (or `server`) starts the Server, `backup` and `storage cleanup` are maintenance commands, and `context-report` is an offline context-governance report over existing conversations; it does not call a model or modify conversations:

```sh
pnpm start -- context-report --min-turns 10 --limit 20 --output context-report.md
```

`--env <path>` loads startup overrides from a dotenv file. Defaults are storage `~/.corvex`, database `~/.corvex/state/corvex.db` and listener `0.0.0.0:8080`; `backup --database` defaults to the same database path. There is no `init`, `check-config`, `--config` or `--for`, and no `events` command.

It prints a Markdown table with each conversation's estimated tokens, ACP context usage, nudge decision, compressible token count and active block count.

## Deployment

Corvex runs as a single self-hosted process and can be deployed three ways: the published **npm** package (`@axetroy/corvex`), the **Docker image** (`ghcr.io/axetroy/corvex`, with or without Docker Compose), or a **source build**. All three keep data under one storage root (`/data/corvex` in the container; `~/.corvex` by default) and run the same single `server` process.

For the full walkthrough of each method, which Compose file to use (`compose.yaml` at the repo root vs `deploy/compose.yaml`), a self-contained Compose file for image-only users, and what to mount, see the [Deployment guide](./deployment).

The rest of this page covers day-2 operations for an already-running Server.

## HTTP endpoints

See the [HTTP API reference](./http-api.md) for the complete endpoint list, authentication rules and SSE event payloads.

The console is conversation-first: the left sidebar IS the conversation list, grouped by repository with turn counts and the latest turn status; there is no separate "Conversations" menu item. Selecting a conversation opens it in the workspace. Settings and scheduled tasks are direct buttons in the sidebar quick-links row (admin settings remain at `#/admin`). The scheduled tasks page defaults to active tasks and offers status filters for paused, completed and all tasks. The shell fills the viewport with this collapsible sidebar, a resizable workspace and a toggled file panel, and no footer. The admin console at `#/admin` hosts the system overview, user list, context metrics, execution config, a **Feedback** page, a **Storage** page that lists mirrors/worktrees with size and last-modified time and can run cleanup, and an **Active conversations** page that lists queued/running turns with owner, project and elapsed time and refreshes every 3 seconds, and an **Access verification** page (knowledge-based gate: maintain a bank of 3–50 questions, draw 3 at random per visit, hints visible but answers stored only as hashes — visitors must answer before GitLab login) — wait for that list to be empty before restarting the server, since a restart interrupts in-flight turns; each user also has a personal **Settings** page at `#/settings` with Preferences (language and theme), Models and Personal skills tabs. Language and theme are saved per user in SQLite and reapplied after login from another browser or device; `localStorage` is only a pre-login cache. The admin Settings page is split into Basics / Model / GitLab / Storage / Advanced tabs and edits the model, response language, context budgets (including the context-inspection switch and snapshot caps), GitLab connection, tool switches and retention at runtime. Secrets are redacted in API responses and left blank to keep the saved value, and connection changes reconfigure the GitLab clients immediately.

Conversations can be archived, unarchived and deleted from the sidebar (right-click menu); the floating robot button at the bottom right reports bugs from any page and binds the current conversation and turn when one is open; deletion removes the worktree and is rejected while a turn is running. Each turn is pinned to the server-resolved branch head SHA, persisted in SQLite, and runs with the bounded repository and GitLab tools described in [Architecture](./architecture). The interface supports English and Simplified Chinese, with theme and language preferences that follow the system by default.

## Logs and troubleshooting

Corvex writes structured JSON logs to stdout. In Compose, inspect logs with:

```sh
docker compose logs -f corvex
```

The Server logs OAuth sign-ins, conversation creation, turn start and completion, status transitions, model calls, storage cleanup and the HTTP response status. These logs do not include API keys or user tokens.

| Symptom | Checks |
|---|---|
| `/ops` redirects to `/setup` | Complete the first-run OAuth setup: GitLab URL, client ID, client secret and callback URL. All three OAuth fields are required together. |
| Login fails at the callback | Confirm the redirect URI registered in GitLab exactly matches the callback URL saved in Settings, and that the OAuth application has the required scopes. |
| A user sees no projects | Project search uses that user's GitLab token; check the token's scopes and project visibility. |
| A turn fails immediately | Confirm a model provider and model are configured and activated, and that the API key and Base URL are valid. |
| A turn becomes `stale` | The branch moved or the pinned snapshot changed; send the message again to use the current revision. |
| The Server cannot clone a project | Check GitLab network access, the signed-in user's token permissions, project visibility, and that the Server host has Git installed. |
| `readyz` returns `503` | Check the database path, persistent volume mount, and filesystem permissions. |

## Conversation turns

Conversations and their turns are managed from the console and `/api/ops/conversations`; there is no event CLI command. A running or queued turn can be stopped with **Stop** in the chat input or by calling the cancel endpoint; afterwards its final status is visible under **Tool calls** and **Trace**. Right-click a conversation in the list to archive, unarchive or delete it; deletion also removes the worktree and conversation ref and is rejected while a turn is running. After a crash, restarting resets leftover in-flight turns to queued and replays them, reusing the saved conversation entry and retained worktree; if the owning user's token is unavailable the turn stays queued until the next attempt. Webhook-driven event management commands are deferred, see [ROADMAP.zh_CN.md](https://github.com/axetroy/Corvex/blob/main/ROADMAP.zh_CN.md).

## Git storage cleanup

Preview old workspaces and project mirrors before removing them:

```sh
pnpm start -- storage cleanup --older-than-days 1
pnpm start -- storage cleanup --older-than-days 1 --apply
```

Cleanup is dry-run by default, excludes active workspaces, conversations with queued or running turns, and projects referenced by conversations, and removes only directories older than the selected age. Stop the Server before applying a cleanup to avoid races with a newly queued turn. For Compose, run the command in the Server container:

```sh
docker compose exec corvex \
  node /app/dist/cli.js storage cleanup --apply
```

## Backup, restore, and retention

Create an online SQLite backup while the service is running. The destination must not already exist. `--database` is optional and defaults to `~/.corvex/state/corvex.db`:

```sh
pnpm start -- backup \
  --output ~/.corvex/backups/corvex-$(date +%Y%m%d%H%M%S).db
```

For a container deployment, run the backup command in an environment that can access the mounted database and has the Corvex executable. Protect backups with the same encryption and access controls as the live database; they contain provider API keys and encrypted user tokens.

To restore, stop the Server, preserve the current database for rollback, replace it with a verified backup at the configured database path, and restart the Server. Do not overwrite a live database.

The Server runs retention cleanup at startup and then approximately every 24 hours. Terminal conversation turns, their trace and execution records, cleanup logs and daily token usage use the runtime setting `storage_retention_days` (90 days by default). Audit events use `storage_audit_retention_days` (365 days by default). Queued and running turns are retained. Conversations idle for longer than the retention window are deleted with their messages and turns; a conversation with a queued or running turn is kept so an active conversation is never dropped. Deleting a conversation also removes its Git worktree and saved-changes ref, and startup prunes orphan refs and garbage-collects unreachable mirror objects.

Trajectory data is redacted and size-capped in `src/store.ts`, but it intentionally retains model prompts, tool arguments and results, and model outputs so the console can render the complete session; it may contain repository source, diffs, webpage content or other sensitive text. Protect the database, backups and agent console accordingly, use HTTPS, and restrict operator access. Git mirrors under the storage root (`~/.corvex` by default, or `CORVEX_STORAGE_ROOT`) are not covered by this database cleanup; monitor disk use and define a separate mirror maintenance policy.

## Upgrades and development

Back up the database before upgrading. The application ensures the SQLite schema at startup; deploy the same application version to the Server and keep its data volume. Test the upgrade and restore procedure against a backup before relying on it in production.

From a source checkout, the usual checks are:

```sh
pnpm install --frozen-lockfile
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build
```

The repository CI runs these checks on Node.js 26.12.1. Git must be installed on the Server host.
