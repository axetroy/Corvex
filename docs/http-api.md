# HTTP API

Corvex exposes one HTTP surface: health and metrics probes, GitLab OAuth2 setup/login, and the operator API under `/api/ops`. The same server serves the agent console at `/ops`. All endpoints are defined by the Fastify routes in `src/app/http`.

Each endpoint below is one line. Expand it to see the request **input** and response **output**; everything is collapsed by default.

## Authentication and error handling

- `/healthz`, `/readyz`, `/metrics`, `/api/auth/status`, `/api/setup/status` and the OAuth start/callback endpoints are public.
- Operator endpoints require a GitLab OAuth2 session. Each user's GitLab token is used for that user's API and Git calls; there is no shared read/write PAT.
- Settings, model providers, storage maintenance and user/feedback administration are administrator-only.
- Unauthenticated API calls return `401` JSON, never a redirect. The console turns that into a client-side redirect to login or setup.
- `/ops` responds only to `GET` and `HEAD` and carries a strict Content Security Policy with `X-Robots-Tag: noindex`.
- Do not expose `/metrics` publicly unless monitoring requires it; restrict it at the network or proxy layer. Webhook and event endpoints are deferred; see [ROADMAP.zh_CN.md](https://github.com/axetroy/Corvex/blob/main/ROADMAP.zh_CN.md).

## Health and probes

<details>
<summary><code>GET</code> <code>/healthz</code> — Process liveness check.</summary>

**Input:** none.

**Output:** `200` with body `ok`.
</details>

<details>
<summary><code>GET</code> <code>/readyz</code> — Readiness check that pings SQLite.</summary>

**Input:** none.

**Output:** `200` when the database responds; `503` when it is unavailable.
</details>

<details>
<summary><code>GET</code> <code>/metrics</code> — Prometheus text metrics.</summary>

**Input:** none.

**Output:** Prometheus text with `corvex_model_calls_total`, `corvex_model_call_duration_seconds_sum`, `corvex_model_input_tokens_total`, `corvex_model_output_tokens_total`.
</details>

## Authentication and setup

<details>
<summary><code>GET</code> <code>/auth/gitlab</code> — Start GitLab OAuth2 login.</summary>

**Input:** none.

**Output:** redirect to GitLab; `503` when OAuth is not configured.
</details>

<details>
<summary><code>GET</code> <code>/auth/gitlab/callback</code> — OAuth callback.</summary>

**Input:** OAuth `code` / `state` query parameters from GitLab.

**Output:** sets the session cookie and redirects to `/ops#/conversations`.
</details>

<details>
<summary><code>POST</code> <code>/auth/logout</code> — Clear the session.</summary>

**Input:** none.

**Output:** `200`; the session cookie is cleared.
</details>

<details>
<summary><code>GET</code> <code>/api/auth/status</code> — Public status probe for the console route guard.</summary>

**Input:** none.

**Output:** `200` with `{ authenticated, oauthConfigured, setupRequired }`.
</details>

<details>
<summary><code>GET</code> <code>/api/auth/me</code> — Current signed-in user.</summary>

**Input:** none.

**Output:** the user profile, or `401` JSON with `setupRequired` when OAuth is not configured.
</details>

<details>
<summary><code>GET</code> <code>/api/setup/status</code> — Whether OAuth has been configured.</summary>

**Input:** none.

**Output:** `200` with the setup state.
</details>

<details>
<summary><code>POST</code> <code>/api/setup/oauth</code> — First-run OAuth setup.</summary>

**Input:** `{ gitlabBaseUrl, oauthClientId, oauthClientSecret, oauthRedirectUri }`.

**Output:** `200` when stored; the values are persisted in SQLite.
</details>

<details>
<summary><code>GET</code> <code>/ops</code> — Agent console.</summary>

**Input:** none (session cookie).

**Output:** the console HTML; requires GitLab OAuth2 login.
</details>

## Projects

<details>
<summary><code>GET</code> <code>/api/ops/overview</code> — Console summary.</summary>

**Input:** none.

**Output:** conversation turn counts, oldest queued age and model call metrics.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/projects</code> — Search visible projects.</summary>

**Input:** `q` (search text), `limit`, `offset`.

**Output:** a page of projects visible to the signed-in user.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/projects/&lt;id&gt;</code> — Repository metadata.</summary>

**Input:** path `id`.

**Output:** repository metadata for the panel opened from the project name.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/projects/&lt;id&gt;/branches</code> — Search branches.</summary>

**Input:** path `id`; `q`, `limit`, `offset`.

**Output:** a page of branches for the project.
</details>

## Conversations

<details>
<summary><code>GET</code> <code>/api/ops/conversations</code> — List conversations.</summary>

**Input:** `archived=true|false` (optional filter).

**Output:** conversations with turn counts and latest turn status.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;</code> — Conversation detail.</summary>

**Input:** path `id`; optionally `If-None-Match` carrying the `ETag` of a previous response.

**Output:** the conversation, its messages and the derived system prompt, with an `ETag`. A matching `If-None-Match` returns `304` with no body, so the console can poll without re-reading and re-rendering unchanged history.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations</code> — Create a pinned conversation.</summary>

**Input:** `{ projectId, targetBranch, message, mode?, responseLanguage?, uploadIds? }`.

**Output:** `202` with the created conversation and its first turn.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/messages</code> — Enqueue the next turn.</summary>

**Input:** `{ message, delivery?: "steer" | "queue" | "interrupt", uploadIds?, responseLanguage? }`.

**Output:** `202` with the delivery outcome (`steer` / `queued` / new turn).
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/archive</code> — Archive or unarchive.</summary>

**Input:** `{ archived: true | false }`.

**Output:** `200` with the updated conversation.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/feedback</code> — Report a bug from a conversation.</summary>

**Input:** `{ content, turnId? }`.

**Output:** `201` with the stored feedback (conversation and current turn bound).
</details>

<details>
<summary><code>POST</code> <code>/api/ops/feedback</code> — Report a bug outside a conversation.</summary>

**Input:** `{ content }`.

**Output:** `201` with the stored feedback, unbound to any conversation.
</details>

<details>
<summary><code>DELETE</code> <code>/api/ops/conversations/&lt;id&gt;</code> — Delete a conversation.</summary>

**Input:** path `id`.

**Output:** `200`; turns, messages and process records are removed. Rejected while a turn is running.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/executions</code> — Past commands.</summary>

**Input:** path `id`.

**Output:** past `run_command` invocations (command, backend, exit code, time).
</details>

## Turns and streams

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns</code> — All turns.</summary>

**Input:** path `id`.

**Output:** trajectory and execution records merged into one ordered timeline.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;</code> — One turn.</summary>

**Input:** path `id`, `turnId` (must belong to that conversation).

**Output:** the turn's trajectory, execution records and lifecycle transitions.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/checkpoint</code> — Saved checkpoint.</summary>

**Input:** path `id`, `turnId`.

**Output:** the checkpoint commit SHA, parent SHA and changed paths.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/restore</code> — Restore to that moment.</summary>

**Input:** path `id`, `turnId`; `{ confirm: true }`.

**Output:** `200`; moves the changes ref and truncates later turns, messages, trajectory and attachments. Rejected while a turn is active.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/fork</code> — Fork from a checkpoint.</summary>

**Input:** path `id`, `turnId`; `{ message }`.

**Output:** `202` with the new conversation, copying history up to the checkpoint. The source is unchanged.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/stream</code> — SSE turn stream.</summary>

**Input:** path `id`, `turnId`.

**Output:** Server-Sent Events (`text`, `thinking`, `tool`, `exec`, `context`, `interjection`, `subagent`), ending with `done`. See [Turn streams](#turn-streams).
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/cancel</code> — Cancel a turn.</summary>

**Input:** path `id`, `turnId`.

**Output:** `202`; a queued or running turn is cancelled, otherwise `409`.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/executions/&lt;execId&gt;/cancel</code> — Stop one command.</summary>

**Input:** path `id`, `turnId`, `execId`.

**Output:** `202`; stops one running command without cancelling the turn, otherwise `409`.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/stats</code> — Usage and timing.</summary>

**Input:** path `id`.

**Output:** aggregate usage and timing for the conversation, plus a per-turn breakdown.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/context</code> — Context summary.</summary>

**Input:** path `id`.

**Output:** per-request context snapshot summaries (no item previews).
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/context/&lt;seq&gt;</code> — One request's context.</summary>

**Input:** path `id`, `seq`.

**Output:** the full bounded items for that request.
</details>

## Changes and files

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/graph</code> — Commit graph.</summary>

**Input:** path `id`; `limit`, author filter.

**Output:** a read-only commit graph from the project mirror with the pinned SHA and conversation commits highlighted.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/authors</code> — Authors.</summary>

**Input:** path `id`.

**Output:** the author filter list for the commit graph.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/commit/&lt;sha&gt;</code> — Commit details.</summary>

**Input:** path `id`, `sha`.

**Output:** commit metadata and diffstat.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/commit/&lt;sha&gt;/patch</code> — Downloadable patch.</summary>

**Input:** path `id`, `sha`.

**Output:** a `git apply`-able patch download.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/files/tree</code> — Worktree tree.</summary>

**Input:** path `id`; directory path.

**Output:** the pinned worktree listing (GitLab fallback), or `409` when the worktree was reclaimed.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/files/content</code> — File content.</summary>

**Input:** path `id`; file path.

**Output:** bounded text content of a worktree file.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/files/image</code> — Image preview.</summary>

**Input:** path `id`; file path.

**Output:** image bytes with `x-corvex-file-source` header.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/changes</code> — Saved changes.</summary>

**Input:** path `id`.

**Output:** the conversation's saved changes ref and worktree diff.
</details>

<details>
<summary><code>DELETE</code> <code>/api/ops/conversations/&lt;id&gt;/changes</code> — Remove saved changes.</summary>

**Input:** path `id`.

**Output:** `200`; removes the changes ref and worktree.
</details>

## Storage

<details>
<summary><code>GET</code> <code>/api/ops/storage/cleanups</code> — Cleanup history.</summary>

**Input:** none.

**Output:** recent Git storage cleanup records from the CLI, daily retention and the console.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/storage/cleanup</code> — Preview or run cleanup.</summary>

**Input:** `{ apply: false | true }`.

**Output:** the cleanup result; queued and running turns are protected.
</details>

## Model providers

<details>
<summary><code>GET</code> <code>/api/ops/model-providers</code> — List providers.</summary>

**Input:** none.

**Output:** providers with their models; API keys are never returned.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers</code> — Add a provider.</summary>

**Input:** `{ name, baseUrl, apiKey }`.

**Output:** `200` with the created provider (key redacted).
</details>

<details>
<summary><code>PUT</code> <code>/api/ops/model-providers/&lt;id&gt;</code> — Edit a provider.</summary>

**Input:** path `id`; `{ name?, baseUrl?, apiKey? }` (empty `apiKey` keeps the saved value).

**Output:** `200` with the updated provider.
</details>

<details>
<summary><code>DELETE</code> <code>/api/ops/model-providers/&lt;id&gt;</code> — Remove a provider.</summary>

**Input:** path `id`.

**Output:** `200`; the provider and its models are removed.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers/&lt;id&gt;/models</code> — Add a model.</summary>

**Input:** path `id`; `{ name, contextWindow, maxOutputTokens, supportsVision? }`.

**Output:** `200` with the created model.
</details>

<details>
<summary><code>PUT</code> / <code>DELETE</code> <code>/api/ops/model-providers/&lt;id&gt;/models/&lt;modelId&gt;</code> — Edit or remove a model.</summary>

**Input:** path `id`, `modelId`; fields to update for `PUT`.

**Output:** `200` with the updated model, or confirmation of removal.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers/&lt;id&gt;/models/&lt;modelId&gt;/activate</code> — Select the active model.</summary>

**Input:** path `id`, `modelId`.

**Output:** `200`; the model becomes the active global model. The first model added is active by default.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers/test</code> · <code>/api/ops/model-providers/&lt;id&gt;/models/test</code> — Connection tests.</summary>

**Input:** provider/model parameters to test.

**Output:** the test result; the API key is never echoed.
</details>

## Settings

<details>
<summary><code>GET</code> <code>/api/ops/settings</code> — Effective runtime settings.</summary>

**Input:** none.

**Output:** the effective settings map, including `updated_at` / `updated_by` for overridden keys and `configPath: null` (there is no config file).
</details>

<details>
<summary><code>PUT</code> <code>/api/ops/settings</code> — Replace runtime settings.</summary>

**Input:** the complete editable settings set.

**Output:** `200`; stores the set in SQLite (the source of truth after the first save) and applies it to subsequent turns.
</details>

## Per-user (me)

<details>
<summary><code>GET</code> / <code>POST</code> <code>/api/ops/me/model-providers</code> — Per-user providers.</summary>

**Input:** provider fields for `POST`.

**Output:** the user's own providers; system providers are read-only here.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/skills</code> — Enabled skills.</summary>

**Input:** none.

**Output:** enabled conversation skills (SKILL.md following [agentskills.io](https://agentskills.io/specification)) for the signed-in user.
</details>

## Skills administration

<details>
<summary><code>GET</code> / <code>POST</code> <code>/api/ops/admin/skills</code> · <code>PUT</code> / <code>DELETE</code> <code>/api/ops/admin/skills/&lt;id&gt;</code> — Skill CRUD.</summary>

**Input:** the full SKILL.md for create/update.

**Output:** the skill list or the stored skill. The seven seeded system skills can be edited or disabled but not deleted.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/me/skills/verify</code> · <code>/api/ops/admin/skills/verify</code> — Consistency check.</summary>

**Input:** `{ checkOnly: true }` reports without restoring.

**Output:** per-skill lock/disk consistency result.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/me/skills/update/check</code> · <code>/api/ops/admin/skills/update/check</code> — Update check.</summary>

**Input:** none.

**Output:** per-skill update status from the recorded source. System/manual/upload skills are not updatable.
</details>

<details>
<summary><code>POST</code> <code>/api/ops/me/skills/update/prepare</code> · <code>/api/ops/admin/skills/update/prepare</code> — Prepare an update.</summary>

**Input:** none.

**Output:** an update preview token, applied with the existing import endpoint.
</details>

## Administration

<details>
<summary><code>GET</code> <code>/api/ops/admin/users</code> · <code>PUT</code> <code>/api/ops/admin/users/&lt;id&gt;</code> — User administration.</summary>

**Input:** `{ admin }` to grant/revoke admin, `{ disabled }` to disable/enable.

**Output:** the user list or the updated user. Disabling clears tokens and sessions; an administrator cannot revoke or disable itself, and at least one administrator must remain.
</details>

<details>
<summary><code>GET</code> / <code>PUT</code> / <code>DELETE</code> <code>/api/ops/admin/execution</code> — Execution config.</summary>

**Input:** execution config fields (enabled, backend, sandbox/local limits) for `PUT`.

**Output:** the execution config; stored in SQLite and validated fail-closed. `CORVEX_EXECUTION_*` environment variables only seed startup defaults before the first save.
</details>

<details>
<summary><code>GET</code> <code>/api/ops/admin/storage</code> — Storage scan.</summary>

**Input:** none.

**Output:** a read-only scan of Git mirrors and worktrees with size and last-modified time; bounded and marked `truncated` at the limit.
</details>

<details>
<summary><code>GET</code> / <code>PATCH</code> <code>/api/ops/admin/feedback</code> · <code>GET</code> <code>/api/ops/admin/feedback/&lt;id&gt;/export</code> — Feedback administration.</summary>

**Input:** `status=unresolved|pending|in_progress|resolved`, pagination for the list; `{ status?, note? }` for `PATCH`.

**Output:** the paginated feedback list, the updated report, or a bounded redacted Markdown issue download (`.md`) with context and every turn. Handle downloads as sensitive data.
</details>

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
| `subagent` | Subagent lifecycle and bounded activity; same id replaces the previous snapshot. |
| `done` | Terminal status of the turn. |

See [Architecture](./architecture.md) for how turns, trajectories and context snapshots are stored, and [Operations](./operations.md) for deployment and CLI commands.