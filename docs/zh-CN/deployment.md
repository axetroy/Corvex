# 部署

Corvex 是单一的自托管进程。本页介绍三种受支持的运行方式、需要挂载哪些目录，以及到底该用哪个 Compose 文件。日常运维（日志、备份/恢复、保留策略、升级与故障排查）见[运行环境与运维](./operations)。

## 我该选哪种方式？

| 方式 | 适合场景 | 运行环境要求 |
|---|---|---|
| **npm**（`@axetroy/corvex`） | 已运行 Node.js、希望轻量安装的主机 | Node.js 26.12.1+、宿主 `PATH` 中有 `git` |
| **Docker 镜像 / Compose** | 大多数自托管部署；开箱即用的隔离与加固 | Docker Engine + Compose v2 |
| **源码构建** | 开发与贡献 | Node.js 26.12.1+、pnpm 12.4.1、`git` |

三种方式运行的是同一个 `server` 单进程，数据存储方式也相同。选其一即可。

## 通用要求

- **Node.js 26.12.1+**：npm 与源码方式需要（Corvex 使用内置 `node:sqlite` 模块）。Docker 镜像已内置 Node、Git 与构建好的应用。
- **`git`**：npm 与源码方式需要宿主机提供（对话 worktree）。Docker 镜像已安装 Git。
- **出站网络**：需要能访问配置好的 GitLab API 与模型 API。不需要入站 Webhook 地址。
- **持久且可写的存储**：用于 SQLite 与 Git 数据。SQLite 运行在 WAL 模式，应选择可靠支持锁定的本地文件系统/卷，不要假定任意网络文件系统都适用。

无论用哪种方式，首次运行流程相同：打开 `/ops`，在 `/setup` 填写 GitLab OAuth Application，登录后于「设置 → 模型」添加模型供应商。

---

## 方式一 —— npm

全局安装已发布的包并启动 Server：

```sh
npm install -g @axetroy/corvex
corvex server
```

不带子命令（或 `server`）启动 Server。默认值：存储 `~/.corvex`、数据库 `~/.corvex/state/corvex.db`、监听 `0.0.0.0:8080`。

用 `CORVEX_*` 环境变量覆盖启动值，或从 dotenv 文件加载：

```sh
CORVEX_LISTEN=0.0.0.0:9000 corvex server
corvex server --env /etc/corvex.env
```

升级与卸载：

```sh
npm update -g @axetroy/corvex
npm uninstall -g @axetroy/corvex
```

该包只包含构建产物 `dist`（含编译后的运维台），因此无需构建步骤。宿主机必须安装 `git`。

---

## 方式二 —— Docker 镜像

每次发版都会向 GHCR 推送多架构（`linux/amd64`、`linux/arm64`）镜像：

- `ghcr.io/axetroy/corvex:latest` —— 最新稳定发布版本
- `ghcr.io/axetroy/corvex:1.2.3`（同时有 `1.2` 和 `1`）—— 固定的语义化版本
- `ghcr.io/axetroy/corvex:main` —— `main` 分支最近一次构建

GHCR 的包可见性决定是否允许匿名拉取；如部署不应要求 `docker login`，首次发布后请将镜像包设为公开。

### 需要挂载哪些目录

Corvex 把**所有**持久化状态都放在同一个存储根目录下，因此只需一个持久化挂载。应用会在其中创建 `state/corvex.db`（SQLite）、`mirrors/`（项目 Git 镜像）、`workspaces/`（每会话 worktree）、`skills/` 与 `user-skills/`（技能），以及 `exec-cache/` / `exec-tmp/`（执行后端缓存）。挂载存储根目录即可同时覆盖数据库、镜像、worktree 与技能 —— 不需要逐个挂载子目录。

| 容器内路径 | 内容 | 挂载方式 |
|---|---|---|
| `/data/corvex` | 存储根目录：数据库、镜像、worktree、技能、执行缓存 | 持久化卷或 bind mount（必需） |
| `/tmp` | 临时文件 | `tmpfs`（只读根文件系统时推荐） |

把 `CORVEX_STORAGE_ROOT` 指向该挂载点，并通过 `CORVEX_DATABASE` 让数据库留在其中（默认 `/data/corvex/state/corvex.db`）。只有当把 `CORVEX_DATABASE` 设到存储根目录**之外**的路径时，才需要为它额外挂载。

默认部署不挂载容器运行时 socket。只有启用执行 **sandbox** 后端时，Server 才还需要访问该 socket（例如 `/var/run/docker.sock`）；参见 [execution-design.md](https://github.com/axetroy/Corvex/blob/main/execution-design.md)。

### docker run（命名卷）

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

### docker run（bind mount）

bind mount 目录必须可被容器内的 `node` 用户（uid 1000）写入：

```sh
mkdir -p /srv/corvex
chown 1000:1000 /srv/corvex      # 或：sudo chown 1000:1000 /srv/corvex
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

仓库里有两个 Compose 文件，用哪个很重要：

| 文件 | 何时使用 | 它是什么 |
|---|---|---|
| `compose.yaml`（仓库根目录） | 你在**源码检出目录内**，想用短命令 | 一个精简入口，`include` 了 `deploy/compose.yaml`，让根目录下直接用 `docker compose` |
| `deploy/compose.yaml` | 想显式使用完整的服务定义 | 唯一的服务定义来源：镜像、端口、卷、加固、健康检查、资源限制 |

两者描述的是同一个 `corvex` 服务，默认都使用 `ghcr.io/axetroy/corvex`。在检出根目录：

```sh
docker compose pull      # 使用已发布镜像
docker compose up -d
```

在 `docker compose up` 加 `--build` 可改为从本地源码构建而非拉取。要固定到某个发布版本，在 `.env` 中设置 `CORVEX_IMAGE_TAG=1.2.3`。

**如果你只有镜像、没有源码检出**，自己写一个 `compose.yaml` 即可 —— 下面这份自包含文件就是全部所需：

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

然后：

```sh
docker compose pull
docker compose up -d
```

`deploy/compose.yaml` 中的默认资源限制为 1 CPU / 1 GiB、256 个 PID。可通过 `CORVEX_MEM_LIMIT`、`CORVEX_CPUS`、`CORVEX_PIDS_LIMIT` 覆盖。JSON 日志单个最大 10 MiB，保留 3 个文件。

---

## 方式三 —— 源码构建

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start              # 等价于 `pnpm start -- server`
```

`pnpm start -- --env .env` 从 dotenv 文件加载启动覆盖。这是开发与贡献使用的方式；完整开发流程见 [README](https://github.com/axetroy/Corvex)。

---

## 安全地暴露运维台

Compose 端口映射与默认监听都是普通 HTTP。请在可信反向代理或负载均衡器处终止 TLS，并把 GitLab API、数据库卷与指标端点限制在可信网络内。安装完成后，OAuth 回调地址必须通过 HTTPS 指回运维台。

## 下一步

- [运行环境与运维](./operations) —— 日志、备份/恢复、保留策略、升级、故障排查。
- [配置参考](./configuration) —— 每个 `CORVEX_*` 变量与运行时设置。