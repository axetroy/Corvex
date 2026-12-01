# Deployment

Corvex is a single self-hosted process. This page covers the three supported ways to run it, what to mount, and which Compose file to use. For day-2 operations — logs, backup/restore, retention, upgrades and troubleshooting — see [Runtime and operations](./operations).

## Which method should I use?

| Method | Best for | Runtime needs |
|---|---|---|
| **npm** (`@axetroy/corvex`) | Hosts that already run Node.js and want a lightweight install | Node.js 26.12.1+, `git` on `PATH` |
| **Docker image / Compose** | Most self-hosted deployments; isolation and hardening out of the box | Docker Engine + Compose v2 |
| **Source build** | Development and contributing | Node.js 26.12.1+, pnpm 12.4.1, `git` |

All three run the same single `server` process and store data the same way. Pick one.

## Common requirements

- **Node.js 26.12.1+** for the npm and source methods (Corvex uses the built-in `node:sqlite` module). The Docker image already bundles Node, Git and the built application.
- **`git`** on the host for the npm and source methods (conversation worktrees). The Docker image installs Git.
- **Outbound network** to the configured GitLab API and the model API. No inbound webhook URL is required.
- **Persistent, writable storage** for SQLite and Git data. SQLite runs in WAL mode, so use a local filesystem/volume with reliable locking rather than an arbitrary network filesystem.

After any method, the first-run flow is the same: open `/ops`, complete `/setup` with the GitLab OAuth application, sign in, then add a model provider under **Settings → Model**.

---

## Method 1 — npm

Install the published package globally and start the server:

```sh
npm install -g @axetroy/corvex
corvex server
```

`corvex` with no subcommand (or `server`) starts the Server. Defaults: storage `~/.corvex`, database `~/.corvex/state/corvex.db`, listener `0.0.0.0:8080`.

Override startup values with `CORVEX_*` environment variables, or load them from a dotenv file:

```sh
CORVEX_LISTEN=0.0.0.0:9000 corvex server
corvex server --env /etc/corvex.env
```

Upgrade and uninstall:

```sh
npm update -g @axetroy/corvex
npm uninstall -g @axetroy/corvex
```

The package ships only the built `dist` (including the compiled console), so no build step is needed. `git` must be installed on the host.

---

## Method 2 — Docker image

Each release publishes a multi-arch (`linux/amd64`, `linux/arm64`) image to GHCR:

- `ghcr.io/axetroy/corvex:latest` — the latest stable release
- `ghcr.io/axetroy/corvex:1.2.3` (also `1.2` and `1`) — a pinned semantic version
- `ghcr.io/axetroy/corvex:main` — the most recent build of the `main` branch

GHCR package visibility controls anonymous pulls; make the package public after its first publish if a deployment should not require `docker login`.

### What to mount

Corvex keeps **all** persistent state under a single storage root, so you only need one persistent mount. Inside it the application creates `state/corvex.db` (SQLite), `mirrors/` (project Git mirrors), `workspaces/` (per-conversation worktrees), `skills/` and `user-skills/` (skills), and `exec-cache/` / `exec-tmp/` (execution-backend caches). Mounting the storage root covers the database, mirrors, workspaces and skills together — you do not mount each subdirectory separately.

| Container path | Contents | Mount |
|---|---|---|
| `/data/corvex` | Storage root: database, mirrors, workspaces, skills, exec caches | Persistent volume or bind mount (required) |
| `/tmp` | Ephemeral temp files | `tmpfs` (recommended with a read-only root) |

Point `CORVEX_STORAGE_ROOT` at the mount and keep the database inside it via `CORVEX_DATABASE` (default `/data/corvex/state/corvex.db`). Only if you set `CORVEX_DATABASE` to a path **outside** the storage root do you need a second mount for it.

The default deployment does not mount the container-runtime socket. Only if you enable the execution **sandbox** backend does the Server also need access to that socket (for example `/var/run/docker.sock`); see [execution-design.md](https://github.com/axetroy/Corvex/blob/main/execution-design.md).

### docker run (named volume)

```sh
docker run -d \
  --name corvex \
  --restart unless-stopped \
  -p 8080:8080 \
  -v corvex-data:/data/corvex \
  -e CORVEX_STORAGE_ROOT=/data/corvex \
  -e CORVEX_DATABASE=/data/corvex/state/corvex.db \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  ghcr.io/axetroy/corvex:latest
```

### docker run (bind mount)

A bind mount must be writable by the container's `node` user (uid 1000):

```sh
mkdir -p /srv/corvex
chown 1000:1000 /srv/corvex      # or: sudo chown 1000:1000 /srv/corvex
docker run -d \
  --name corvex \
  --restart unless-stopped \
  -p 8080:8080 \
  -v /srv/corvex:/data/corvex \
  -e CORVEX_STORAGE_ROOT=/data/corvex \
  -e CORVEX_DATABASE=/data/corvex/state/corvex.db \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  ghcr.io/axetroy/corvex:latest
```

### Docker Compose

There are two Compose files in the repository, and it matters which one you use:

| File | Use it when | What it is |
|---|---|---|
| `compose.yaml` (repo root) | You are **inside a source checkout** and want the short commands | A thin entry that `include`s `deploy/compose.yaml`; lets plain `docker compose` work from the repo root |
| `deploy/compose.yaml` | You want the full service definition explicitly | The single source of truth: image, port, volume, hardening, healthcheck, resource limits |

Both describe the same single `corvex` service using `ghcr.io/axetroy/corvex` by default. From a checkout root:

```sh
docker compose pull      # uses the published image
docker compose up -d
```

Add `--build` to `docker compose up` to build from local source instead of pulling. To pin a release, set `CORVEX_IMAGE_TAG=1.2.3` in `.env`.

**If you only have the image and no checkout**, write your own `compose.yaml` — this self-contained file is all you need:

```yaml
services:
  corvex:
    image: ghcr.io/axetroy/corvex:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      CORVEX_STORAGE_ROOT: /data/corvex
      CORVEX_DATABASE: /data/corvex/state/corvex.db
    volumes:
      - corvex-data:/data/corvex
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/readyz"]
      interval: 30s
      timeout: 5s
      retries: 3

volumes:
  corvex-data:
```

Then:

```sh
docker compose pull
docker compose up -d
```

Compose resource defaults in `deploy/compose.yaml` are 1 CPU / 1 GiB and 256 PIDs. Override them with `CORVEX_MEM_LIMIT`, `CORVEX_CPUS`, and `CORVEX_PIDS_LIMIT`. JSON logs rotate at 10 MiB with three files retained.

---

## Method 3 — source build

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start              # equivalent to `pnpm start -- server`
```

`pnpm start -- --env .env` loads startup overrides from a dotenv file. This is the method used for development and contributing; see the [README](https://github.com/axetroy/Corvex) for the full development workflow.

---

## Exposing the console safely

The Compose port mapping and the default listener are plain HTTP. Terminate TLS at a trusted reverse proxy or load balancer, and keep the GitLab API, database volume and metrics endpoint restricted to trusted networks. After setup, the OAuth callback URL must point back to the console over HTTPS.

## Next steps

- [Runtime and operations](./operations) — logs, backup/restore, retention, upgrades, troubleshooting.
- [Configuration](./configuration) — every `CORVEX_*` variable and runtime setting.