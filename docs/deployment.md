# Deployment

Corvex is a single self-hosted process. This page covers the three supported ways to run it, what to mount, and which Compose file to use. For day-2 operations — logs, backup/restore, retention, upgrades and troubleshooting — see [Runtime and operations](./operations).

## Which method should I use?

| Method | Best for | Runtime needs |
|---|---|---|
| **npm** (`@axetroy/corvex`) | Hosts that already run Node.js and want a lightweight install | Node.js 26.12.1+, `git` on `PATH` |
| **Docker image / Compose** | Most self-hosted deployments; isolation and hardening out of the box | Docker Engine + Compose v2 |
| **Source build** | Development and contributing | Node.js 26.12.1+, pnpm 12.30.1, `git` |

All three run the same single `server` process and store data the same way. Pick one.

## Common requirements

- **Node.js 26.12.1+** for the npm and source methods (Corvex uses the built-in `node:sqlite` module). The Docker image already bundles Node, Git, the Docker CLI (for the execution sandbox backend) and the built application.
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

The default deployment does not mount the container-runtime socket. Only if you enable the execution **sandbox** backend does the Server also need access to that socket (for example `/var/run/docker.sock`); see [execution-design.md](https://github.com/axetroy/Corvex/blob/main/execution-design.md). For a Docker deployment, Corvex translates container paths to host paths via its mount table, so named volumes and bind mounts at different host/container paths both work — see [Execution sandbox](#execution-sandbox-run-command-in-a-container) below.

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
| `deploy/compose.yaml` | You want the full service definition explicitly | The single source of truth: Corvex and nginx services, volumes, hardening, healthcheck, resource limits |

Both start Corvex and an nginx reverse proxy. The Corvex service is only reachable inside the Compose network; nginx exposes ports 80 and 443. From a checkout root:

```sh
docker compose pull      # uses the published image
docker compose up -d
```

Add `--build` to `docker compose up` to build from local source instead of pulling. To pin a release, set `CORVEX_IMAGE_TAG=1.2.3` in `.env`.

#### HTTPS certificates

The nginx service expects a certificate and private key at `deploy/certs/fullchain.pem` and `deploy/certs/privkey.pem`. Create the directory and put your certificate files there before starting Compose:

```sh
mkdir -p deploy/certs
# Copy your certificate chain to deploy/certs/fullchain.pem
# Copy its matching private key to deploy/certs/privkey.pem
```

In `deploy/nginx.conf`, replace `server_name _;` with your domain so nginx serves the intended host. The certificate must be valid for that domain. HTTP on port 80 redirects to HTTPS; port 8080 is not published to the host. Configure certificate issuance and renewal with your certificate provider, then reload nginx after renewing the files:

```sh
docker compose exec nginx nginx -s reload
```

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

## Execution sandbox (run_command in a container)

When execution is enabled, the agent can run free-form commands (`pnpm test`, `tsc --noEmit`, …) through the `run_command` tool. The **sandbox** backend runs each command in a throwaway container (`corvex-exec:latest` by default) with the same uid/gid as the Corvex process, read-only rootfs, dropped capabilities, CPU/memory/PID limits and a json-file log cap. Matching the uid avoids EACCES on bind-mounted directories (which are owned by whoever runs Corvex). The sandbox is a **reduced** blast radius, not an absolute boundary — see [execution-design.md](https://github.com/axetroy/Corvex/blob/main/execution-design.md).

The sandbox image is published to GHCR as `ghcr.io/axetroy/corvex-exec`, with the same tag strategy as the server image: `main` on `main`, plus the version and `latest` on each `v*` release. Pull it instead of building locally:

```sh
docker pull ghcr.io/axetroy/corvex-exec:latest
docker tag ghcr.io/axetroy/corvex-exec:latest corvex-exec:latest
```

Or build it yourself from [`Dockerfile.exec`](https://github.com/axetroy/Corvex/blob/main/Dockerfile.exec).

The sandbox backend talks to a container runtime through a socket and spawns sibling containers on the **host** daemon. The Corvex Docker image bundles the `docker` CLI (installed via `apk add docker-cli`), so no extra client is needed. For a Docker deployment of Corvex this has two consequences:

1. **The storage root can be a named volume or a bind mount at any host path.** Corvex reads `/proc/self/mountinfo` and translates the container-side paths it passes to `docker run --mount source=...` into the corresponding host paths, so the sibling sandbox container can bind-mount the conversation worktree (and the mirror/cache/tmp dirs, all under the storage root) even when the host path differs from `/data/corvex`. If no mount-table entry matches, the path is used unchanged (npm/source deployments, where Corvex runs on the host).
2. **Mount the Docker socket into Corvex, and build the sandbox image on the host daemon once:**

   ```sh
   docker build -f Dockerfile.exec -t corvex-exec:latest .
   ```

### docker compose (sandbox)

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
      CORVEX_EXECUTION_ENABLED: "true"
      CORVEX_EXECUTION_BACKEND: sandbox
      CORVEX_EXECUTION_SANDBOX_IMAGE: corvex-exec:latest
      CORVEX_EXECUTION_SANDBOX_SOCKET: /var/run/docker.sock
    volumes:
      # 同一绝对路径：沙箱兄弟容器按此路径 bind mount worktree
      - /data/corvex:/data/corvex
      - /var/run/docker.sock:/var/run/docker.sock
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
```

### docker run (sandbox)

```sh
docker run -d \
  --name corvex \
  --restart unless-stopped \
  -p 8080:8080 \
  -v /data/corvex:/data/corvex \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e CORVEX_STORAGE_ROOT=/data/corvex \
  -e CORVEX_DATABASE=/data/corvex/state/corvex.db \
  -e CORVEX_EXECUTION_ENABLED=true \
  -e CORVEX_EXECUTION_BACKEND=sandbox \
  -e CORVEX_EXECUTION_SANDBOX_IMAGE=corvex-exec:latest \
  -e CORVEX_EXECUTION_SANDBOX_SOCKET=/var/run/docker.sock \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges \
  ghcr.io/axetroy/corvex:latest
```

### Configuration notes

- The `CORVEX_EXECUTION_*` variables only seed startup defaults **before the first save**. Once an administrator saves **Settings → Execution** in the admin console, the values in SQLite (`execution_config`) apply immediately and the env vars no longer override them.
- `backend: local` is rejected outside development (it requires `CORVEX_DEV=1` and `local.allow_unsafe`); production must use `sandbox`.
- `sandbox` requires both an image and a socket. The Corvex Docker image bundles the `docker` CLI (Alpine `docker-cli` package); no extra client is needed inside the container. `tmpfs_size_mb` (16–4096, default 2048) sizes the container `/tmp`; `log_max_size_mb` (1–1024, default 4) and `log_max_file` (1–100, default 2) cap the Docker json-file log so a command printing endlessly cannot fill the host disk.
- The default network is `bridge` (so dependency installs work). Set it to `none` in the admin console to fully block egress — but package installs then fail.
- Mounting the Docker socket is effectively root on the host. Only enable the sandbox on a host and deployment you trust.

## Exposing the console safely

The Compose port mapping and the default listener are plain HTTP. Terminate TLS at a trusted reverse proxy or load balancer, and keep the GitLab API, database volume and metrics endpoint restricted to trusted networks. After setup, the OAuth callback URL must point back to the console over HTTPS.

## Next steps

- [Runtime and operations](./operations) — logs, backup/restore, retention, upgrades, troubleshooting.
- [Configuration](./configuration) — every `CORVEX_*` variable and runtime setting.