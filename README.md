# Corvex

Corvex is a self-hosted GitLab agent built as a single TypeScript application powered by the Pi SDK. See [design.md](design.md) for the architecture and the [documentation](https://axetroy.github.io/Corvex/).

## Overview

Corvex runs persistent conversations in the ops console. Each conversation is bound to one repository branch and a pinned revision, and runs inline in the Server process.

- The console discovers every repository visible to the signed-in user's GitLab token and stores conversations and turns in SQLite.
- Each turn keeps its own trajectory, execution records, a streaming reply and bounded per-request context snapshots; the workspace includes Context and Trace inspectors, a read-only Git graph, file browser and conversation records.
- Conversations may read and, with explicit user intent, write to GitLab through bounded tools; the Git tool set is confined to the conversation worktree and local mirror.
- Commands run through the conversation-bound `run_command` tool, or `run_skill_command` for fixed commands declared by a skill, when the execution environment is enabled; bundled skill files are never auto-executed.
- Prometheus metrics and a storage cleanup console support operations.

Webhook-driven task events (review, chat, explain, fix, Issue implementation) are not part of this stage; see [ROADMAP.zh_CN.md](ROADMAP.zh_CN.md) for the deferred design.

See the [getting started guide](https://axetroy.github.io/Corvex/guide), [configuration reference](https://axetroy.github.io/Corvex/configuration), [architecture](https://axetroy.github.io/Corvex/architecture), and [operations guide](https://axetroy.github.io/Corvex/operations) for setup and safety details.

## Quick start

Install from npm (requires Node.js 26.12.1):

```sh
npm install -g @axetroy/corvex
corvex server
```

Or run without installing:

```sh
npx @axetroy/corvex server
```

To build from a source checkout (pnpm 12.4.1):

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start
```

There is no configuration file: storage defaults to `~/.corvex` (database `~/.corvex/state/corvex.db`) and the listener to `0.0.0.0:8080`; optional `CORVEX_*` environment overrides can be loaded from a dotenv file with `pnpm start -- --env .env`. Complete GitLab OAuth on the `/setup` page, then sign in at `/ops` to create conversations. An older `./data/corvex` + `./data/state/corvex.db` installation is copied to `~/.corvex` once at startup (marker `.migrated-from-legacy`); setting `CORVEX_STORAGE_ROOT` or `CORVEX_DATABASE` skips that migration. For Docker Compose, backups, retention and TLS, see the [operations guide](https://axetroy.github.io/Corvex/operations).

## Deployment

Corvex is a single self-hosted process. Deploy it three ways: the published npm package (`@axetroy/corvex`), the prebuilt `ghcr.io/axetroy/corvex` Docker image (with or without Docker Compose), or a source build. From a source checkout, the repository-root `compose.yaml` reuses `deploy/compose.yaml`, so `docker compose up -d` works directly (add `--build` to build locally). See the [deployment guide](https://axetroy.github.io/Corvex/deployment) for all three methods, which Compose file to use, and what to mount.

## Development

```sh
pnpm test
pnpm run lint
pnpm run typecheck
pnpm run build
```

Corvex performs every GitLab API and Git network operation with the signed-in user's OAuth token; it has no shared read/write PAT. GitLab write tools still require explicit user intent. No untrusted-code executor is included.

## License

Corvex is **source-available**, not open-source software. It is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE) (`PolyForm-Noncommercial-1.0.0`).

Core terms:
- **Noncommercial use only.** Any noncommercial purpose is permitted — personal study, research, hobby projects, and use by charitable, educational, public-research, public-safety/health, environmental, or government organizations.
- **Commercial use is not permitted** without a separate license from the licensor.
- You may **use, change, and distribute** copies for permitted (noncommercial) purposes, and must pass along these terms (and any `Required Notice:` lines) to anyone who receives a copy.
- The software is provided **as is**, without warranty; the licensor is not liable for damages.
- No sublicense/transfer of the licenses; patent license is granted but ends if you claim the software infringes a patent.

## Acknowledgements

Corvex uses [acp-kernel](https://github.com/ranxianglei/acp-kernel) for context compression by default. acp-kernel is MIT-licensed with an additional attribution requirement; this notice satisfies it.
