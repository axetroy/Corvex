# Runtime and operations

## Runtime requirements

- Use Node.js 26.12.1 and pnpm 12.4.1 to build or run from source. `pnpm install --frozen-lockfile` installs the locked dependencies.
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

`--env <path>` loads startup overrides from a dotenv file. Defaults are storage `~/.corvex`, database `~/.corvex/state/corvex.db` and listener `0.0.0.0:8080`; `backup --database` defaults to the same database path. Data from an older `./data/corvex` + `./data/state/corvex.db` install is copied to `~/.corvex` once at startup (marker `.migrated-from-legacy`); setting `CORVEX_STORAGE_ROOT` or `CORVEX_DATABASE` skips that migration. There is no `init`, `check-config`, `--config` or `--for`, and no `events` command.

It prints a Markdown table with each conversation's estimated tokens, ACP context usage, nudge decision, compressible token count and active block count.

## Docker Compose

1. Copy `.env.example` to `.env` only for optional deployment/bootstrap values (image tag, resource limits, or `CORVEX_*` overrides such as `CORVEX_GITLAB_BASE_URL`). Keep this file private and do not commit it. There are no shared GitLab tokens: OAuth credentials and model API keys are configured in the console, and every GitLab call uses the signed-in user's token.
2. There is no config file to copy. Compose sets `CORVEX_STORAGE_ROOT=/data/corvex` and `CORVEX_DATABASE=/data/corvex/state/corvex.db`, so storage stays in the named volume and the legacy-data migration is skipped. Set the GitLab base URL, model providers and OAuth application in the console. The console searches every project visible to the signed-in user's GitLab token.
3. Start the Server:

   ```sh
   docker compose --env-file .env -f deploy/compose.yaml pull corvex
   docker compose --env-file .env -f deploy/compose.yaml up -d
   ```

4. Open `/ops`, complete the first-run `/setup` page with the GitLab OAuth application details, sign in, and add a model provider and model under **Settings → Model**. The first model added is activated automatically; later selections apply to subsequent turns without recreating the container.

The single service mounts the named `corvex-data` volume at `/data/corvex`; Compose points both the database and Git root into that volume, and the service publishes port 8080. The sample Compose setup uses a read-only container root filesystem, a temporary `/tmp`, drops Linux capabilities, and enables `no-new-privileges`.

The Compose file uses the `ghcr.io/axetroy/corvex` image by default. To build from a local checkout instead, add `--build` to `docker compose up`. GHCR package visibility controls anonymous pulls; make the package public after its first publish if deployments should not require `docker login`.

Compose resource defaults are 1 CPU/1 GiB and 256 PIDs for the Server. Override them with `CORVEX_MEM_LIMIT`, `CORVEX_CPUS`, and `CORVEX_PIDS_LIMIT`. JSON logs rotate at 10 MiB with three files retained.

Expose the console through HTTPS and keep the GitLab API, database volume, and metrics endpoint restricted to trusted networks. The compose port mapping is plain HTTP; terminate TLS at a trusted reverse proxy or load balancer. On a fresh installation `/ops` redirects to `/setup`; after setup, the OAuth callback URL must point back to the console.

## HTTP endpoints

See the [HTTP API reference](./http-api.md) for the complete endpoint list, authentication rules and SSE event payloads.

The console is conversation-first: the left sidebar IS the conversation list, grouped by repository with turn counts and the latest turn status; there is no separate "Conversations" menu item. Selecting a conversation opens it in the workspace. Settings and scheduled tasks are direct buttons in the sidebar quick-links row (admin settings remain at `#/admin`). The scheduled tasks page defaults to active tasks and offers status filters for paused, completed and all tasks. The shell fills the viewport with this collapsible sidebar, a resizable workspace and a toggled file panel, and no footer. The admin console at `#/admin` hosts the system overview, user list, context metrics, execution config, a **Feedback** page and a **Storage** page that lists mirrors/worktrees with size and last-modified time and can run cleanup; each user also has a personal **Settings** page at `#/settings` with Preferences (language and theme), Models and Personal skills tabs. Language and theme are saved per user in SQLite and reapplied after login from another browser or device; `localStorage` is only a pre-login cache. The admin Settings page is split into Basics / Model / GitLab / Storage / Advanced tabs and edits the model, response language, context budgets (including the context-inspection switch and snapshot caps), GitLab connection, tool switches and retention at runtime. Secrets are redacted in API responses and left blank to keep the saved value, and connection changes reconfigure the GitLab clients immediately.

Conversations can be archived, unarchived and deleted from the sidebar (right-click menu); the floating robot button at the bottom right reports bugs from any page and binds the current conversation and turn when one is open; deletion removes the worktree and is rejected while a turn is running. Each turn is pinned to the server-resolved branch head SHA, persisted in SQLite, and runs with the bounded repository and GitLab tools described in [Architecture](./architecture). The interface supports English and Simplified Chinese, with theme and language preferences that follow the system by default.

## Logs and troubleshooting

Corvex writes structured JSON logs to stdout. In Compose, inspect logs with:

```sh
docker compose --env-file .env -f deploy/compose.yaml logs -f corvex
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

## Git storage cleanup

Preview old workspaces and project mirrors before removing them:

```sh
pnpm start -- storage cleanup --older-than-days 1
pnpm start -- storage cleanup --older-than-days 1 --apply
```

Cleanup is dry-run by default, excludes active workspaces, conversations with queued or running turns, and projects referenced by conversations, and removes only directories older than the selected age. Stop the Server before applying a cleanup to avoid races with a newly queued turn. For Compose, run the command in the Server container:

```sh
docker compose --env-file .env -f deploy/compose.yaml exec corvex \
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

Back up the database before upgrading. The application applies SQLite schema migrations at startup; deploy the same application version to the Server and keep its data volume. Test the upgrade and restore procedure against a backup before relying on it in production.

From a source checkout, the usual checks are:

```sh
pnpm install --frozen-lockfile
pnpm run lint
pnpm run typecheck
pnpm test
pnpm run build
```

The repository CI runs these checks on Node.js 26.12.1. Git must be installed on the Server host.
