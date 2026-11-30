# HTTP API

Corvex exposes one HTTP surface: health and metrics probes, GitLab OAuth2 setup/login, and the operator API under `/api/ops`. The same server serves the agent console at `/ops`. All endpoints are defined by the Fastify routes in `src/app/http`.

## Authentication and error handling

- `/healthz`, `/readyz`, `/metrics`, `/api/auth/status`, `/api/setup/status` and the OAuth start/callback endpoints are public.
- Operator endpoints require a GitLab OAuth2 session. Each user's GitLab token is used for that user's API and Git calls; there is no shared read/write PAT.
- Settings, model providers, storage maintenance and user/feedback administration are administrator-only.
- Unauthenticated API calls return `401` JSON, never a redirect. The console turns that into a client-side redirect to login or setup.
- `/ops` responds only to `GET` and `HEAD` and carries a strict Content Security Policy with `X-Robots-Tag: noindex`.
- Do not expose `/metrics` publicly unless monitoring requires it; restrict it at the network or proxy layer. Webhook and event endpoints are deferred; see [ROADMAP.zh_CN.md](https://github.com/ranxianglei/Corvex/blob/main/ROADMAP.zh_CN.md).

## Endpoint reference

| Method and path | Purpose |
|---|---|
| `GET /healthz` | Process liveness check; returns `200 ok`. |
| `GET /readyz` | Readiness check that pings SQLite; returns `503` if the database is unavailable. |
| `GET /metrics` | Prometheus text metrics for model calls, duration and token totals (`corvex_model_calls_total`, `corvex_model_call_duration_seconds_sum`, `corvex_model_input_tokens_total`, `corvex_model_output_tokens_total`). |
| `GET /auth/gitlab` | Start GitLab OAuth2 login. Returns `503` when OAuth is not configured. |
| `GET /auth/gitlab/callback` | OAuth callback; sets the session cookie and redirects to `/ops#/conversations`. |
| `POST /auth/logout` | Clear the session. |
| `GET /api/auth/status` | Public 200-only status probe used by the console route guard (`authenticated`, `oauthConfigured`, `setupRequired`). |
| `GET /api/auth/me` | Current signed-in user. Returns 401 JSON with `setupRequired` when OAuth is not configured, so the console redirects to `/setup` rather than the unavailable login page. |
| `GET /api/setup/status` | Whether OAuth has been configured. |
| `POST /api/setup/oauth` | First-run setup: GitLab URL and OAuth client ID, secret and callback URL. |
| `GET /ops` | Agent console; requires GitLab OAuth2 login. |
| `GET /api/ops/overview` | Console summary with conversation turn counts, oldest queued age and model call metrics. |
| `GET /api/ops/projects` / `GET /api/ops/projects/<id>` | Search projects visible to the signed-in user / read repository metadata for the panel opened from the project name. |
| `GET /api/ops/projects/<id>/branches` | Search the branches of a project. |
| `GET /api/ops/conversations` / `GET /api/ops/conversations/<id>` | List persistent conversations (turn counts and latest turn status) and their messages; the detail response also carries the derived system prompt. |
| `POST /api/ops/conversations` / `POST /api/ops/conversations/<id>/messages` | Create a pinned conversation or enqueue its next turn. |
| `POST /api/ops/conversations/<id>/archive` | Archive or unarchive a conversation with `{ "archived": true|false }`; the list endpoint accepts `archived=true|false`. |
| `POST /api/ops/conversations/<id>/feedback` | Report a bug from a conversation with `{ "content": "..." }`; the server stores the conversation ID and, when supplied, its current turn ID. |
| `POST /api/ops/feedback` | Report a bug outside a conversation; the feedback is stored without a conversation or turn binding. |
| `DELETE /api/ops/conversations/<id>` | Delete a conversation and its turns, messages and process records; rejected while a turn is running. |
| `GET /api/ops/conversations/<id>/turns` | Read all turns: trajectory and execution records merged into one ordered timeline. |
| `GET /api/ops/conversations/<id>/turns/<turnId>` | Read one turn's trajectory, execution records and lifecycle transitions; the turn must belong to that conversation. |
| `GET /api/ops/conversations/<id>/turns/<turnId>/checkpoint` | Read the turn's saved checkpoint (commit SHA, parent SHA and changed paths). |
| `POST /api/ops/conversations/<id>/turns/<turnId>/restore` | Restore the conversation to that moment: move the local changes ref and truncate later turns, messages, trajectory and attachment records (`confirm: true` required, rejected while a turn is active). |
| `POST /api/ops/conversations/<id>/turns/<turnId>/fork` | Start a new conversation from that checkpoint, copying the history up to it (turns, messages, trajectory and attachments) into the new conversation; the source conversation is unchanged. |
| `GET /api/ops/conversations/<id>/turns/<turnId>/stream` | SSE stream of the running turn's assistant text (`text`), thinking (`thinking`), tool executions (`tool`) and context notices (`context`), ending with `done`. |
| `POST /api/ops/conversations/<id>/turns/<turnId>/cancel` | Request cancellation of a queued or running turn. |
| `GET /api/ops/conversations/<id>/stats` | Aggregate usage and timing for the whole conversation, plus a per-turn breakdown. |
| `GET /api/ops/conversations/<id>/context` / `.../context/<seq>` | Per-request context snapshot summary (no item previews) or the full bounded items for one request. |
| `GET /api/ops/conversations/<id>/git/graph`, `/git/authors`, `/git/commit/:sha`, `/git/commit/:sha/patch` | Read-only commit graph, author filter, commit details and a downloadable patch from the project mirror. |
| `GET /api/ops/conversations/<id>/files/tree`, `/files/content`, `/files/image` | Browse the pinned worktree (with a GitLab fallback) and preview images; image responses carry `x-corvex-file-source`. |
| `GET` / `DELETE /api/ops/conversations/<id>/changes` | Inspect or remove the conversation's saved changes ref and worktree. |
| `GET /api/ops/storage/cleanups` | Recent Git storage cleanup records from the CLI, daily retention and the console. |
| `POST /api/ops/storage/cleanup` | Preview (`apply: false`) or run (`apply: true`) cleanup; queued and running turns are protected. |
| `GET` / `POST /api/ops/model-providers` | List providers with their models, or add a provider; API keys are never returned. |
| `PUT` / `DELETE /api/ops/model-providers/<id>` | Edit or remove a provider and its models; an empty `apiKey` keeps the saved value. |
| `POST /api/ops/model-providers/<id>/models`, `PUT` / `DELETE /api/ops/model-providers/<id>/models/<modelId>` | Add, edit or remove a model. |
| `POST /api/ops/model-providers/<id>/models/<modelId>/activate` | Select the active global model; the first model added is active by default. |
| `POST /api/ops/model-providers/test`, `POST /api/ops/model-providers/<id>/models/test` | Connection tests; results never echo the API key. |
| `GET` / `PUT /api/ops/settings` | Read the effective runtime settings, or replace them. `PUT` stores the submitted set in SQLite (the source of truth after the first save). |
| `GET` / `POST /api/ops/me/model-providers` and the `/api/ops/me/...` variants | Per-user providers, models and activation; system providers are read-only there. |
| `GET /api/ops/admin/users`, `PUT /api/ops/admin/users/<id>` | Administrator-only user list and updates: `{admin}` to grant/revoke admin, `{disabled}` to disable/enable. Disabling clears the user's tokens and all sessions, so they must sign in again once re-enabled. An administrator cannot revoke or disable itself, and a user must be demoted before being disabled; at least one administrator must remain. A disabled user is rejected at login and gets 401 on every API call. |
| `GET /api/ops/skills` | Enabled conversation skills (SKILL.md documents following [agentskills.io/specification](https://agentskills.io/specification)) for every signed-in user. |
| `GET` / `POST /api/ops/admin/skills`, `PUT` / `DELETE /api/ops/admin/skills/<id>` | Administrator CRUD for conversation skills; the seven seeded system skills can be edited or disabled but not deleted. |
| `POST /api/ops/me/skills/verify` / `/api/ops/admin/skills/verify` | Check lock/disk consistency (`checkOnly: true` reports without restoring); the personal and admin endpoints share behavior. |
| `POST /api/ops/me/skills/update/check` / `/api/ops/admin/skills/update/check` | Re-download remote skills from the recorded source and compare directory hashes; read-only, returns per-skill update status. System/manual/upload skills are not updatable. |
| `POST /api/ops/me/skills/update/prepare` / `/api/ops/admin/skills/update/prepare` | Prepare an update preview from the lock-file source only; the returned token is applied with the existing import endpoint. |
| `GET` / `PUT` / `DELETE /api/ops/admin/execution` | Read, save or reset the execution environment config (enabled, backend, sandbox/local limits). Admin-only; stored in SQLite and validated fail-closed; YAML/env is the file fallback. |
| `GET /api/ops/admin/storage` | Read-only scan of Git mirrors and conversation worktrees with size and last-modified time; admin-only, bounded and marked `truncated` when the scan limit is hit. |
| `GET` / `PATCH /api/ops/admin/feedback`, `GET /api/ops/admin/feedback/<id>/export` | Administrator-only feedback list (paginated; defaults to unresolved reports, with `status=unresolved|pending|in_progress|resolved`), handling note/status update, and a bounded Markdown issue download (`.md`) with the feedback context and every turn, its trajectory and execution records, ready to hand to an Agent. Downloads are redacted with `src/redact.ts` and must be handled as sensitive data. |
| `GET /api/ops/conversations/<id>/executions` | Past `run_command` invocations for a conversation (command, backend, exit code, time). |
| `POST /api/ops/conversations/<id>/turns/<turnId>/executions/<execId>/cancel` | Stop one running command without cancelling the turn. |

## Turn streams

`GET /api/ops/conversations/<id>/turns/<turnId>/stream` is a Server-Sent Events endpoint. Events are display-only; the stream never writes to SQLite and closes once the answer is persisted. Polling remains the fallback when the connection drops.

| Event | Payload |
|---|---|
| `text` | Cumulative assistant answer text, with a `reset` flag at the start of each model response. |
| `thinking` | Cumulative reasoning text, also with reset semantics. |
| `tool` | Tool call id, name, input, status and bounded output. |
| `exec` | Live `run_command` terminal delta (chunk, exit, stop). |
| `context` | Bounded context notice with id and text; transient waiting notices are filtered by the console. |
| `interjection` | Notice that a message arrived while the turn was running. |
| `done` | Terminal status of the turn. |

See [Architecture](./architecture.md) for how turns, trajectories and context snapshots are stored, and [Operations](./operations.md) for deployment and CLI commands.
