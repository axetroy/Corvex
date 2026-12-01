---
layout: home

hero:
  name: Corvex
  text: Self-hosted GitLab repository agent
  tagline: Persistent, user-driven conversations that read, edit and reason about your code — in one private process you control.
  actions:
    - theme: brand
      text: Getting started
      link: /guide
    - theme: alt
      text: Using the console
      link: /console
    - theme: alt
      text: View on GitHub
      link: https://github.com/axetroy/Corvex

features:
  - title: Persistent conversations
    details: Bind a repository branch and a pinned commit, then chat with token-by-token streaming replies. Thinking, tool calls, traces, records and stats are kept in SQLite and survive restarts.
  - title: A real workspace, not a chat box
    details: Review per-file changes, browse a read-only commit graph, inspect per-request context, and open a file panel over the pinned worktree — all beside the transcript.
  - title: Bounded repository tools
    details: Read and edit files, run bounded Git commands on a per-conversation worktree, and publish to GitLab only when you explicitly ask. Every tool is scoped to the conversation's project.
  - title: Delegation with subagents
    details: Spawn fresh-context subagents for exploration, review, research or a second opinion. They run with a narrowed tool set, stream live activity, and return only a bounded report.
  - title: Long-task foundations
    details: Auto-continuation with hard round/token budgets, on-disk checkpoints and handoff state, background completion notifications, and resumable turns that survive a restart.
  - title: Skills and slash commands
    details: Load trusted SKILL.md instructions on demand, manage global and personal skills with content hashes, and expose fixed, administrator-declared commands — never arbitrary shell.
  - title: Per-user GitLab access
    details: OAuth2 login with each user's own token. Project scope is exactly what the signed-in user can see; the service holds no shared read/write PAT.
  - title: Self-hosted and private
    details: One Server process backed by SQLite and local Git mirrors. Deploy with Docker Compose, keep data on your own storage, and put it behind HTTPS.
---

## Why Corvex

Corvex turns a GitLab repository into a durable collaborator. Each conversation is pinned to a branch head, executed inline by a single Server process, and persisted so the model sees its real past tool calls rather than only previously spoken text. Authorization, path guards, GitLab writes and budget limits all live in Corvex code — the model proposes, Corvex decides.

## What you can do

- **Understand a codebase** — delegate a read-only exploration and get a concise, source-cited report without polluting the main context.
- **Make reviewed changes** — edit files in the pinned worktree, inspect the diff, then commit and push only when you ask.
- **Run bounded commands** — when execution is enabled, run commands in a sandbox or local backend with a live terminal and single-command stop.
- **Keep long tasks on track** — checkpoints, handoff documents, budgets and background notifications keep hour-level work resumable.

## Get started in minutes

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start              # equivalent to `pnpm start -- server`
```

There is no config file: defaults are `~/.corvex` for storage and `~/.corvex/state/corvex.db` for the database, with startup overrides available through `CORVEX_*` environment variables (or `--env <path>`). Legacy `./data` data is migrated to `~/.corvex` once at startup. Open `/ops`, complete the GitLab OAuth2 setup, add a model provider, and start a conversation. See [Getting started](./guide) for the full walkthrough and [Configuration](./configuration) for every setting.