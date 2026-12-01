# Corvex

Corvex 是基于单一 TypeScript 应用和 Pi SDK 构建的自托管 GitLab 代理。架构说明请参阅 [design.md](design.md)，使用文档请参阅[文档站点](https://axetroy.github.io/Corvex/)。

## 项目概览

Corvex 在运维控制台中运行持久化对话。每个对话绑定一个仓库分支和固定版本，并在 Server 进程内内联执行。

- 控制台可发现当前登录用户的 GitLab 令牌可访问的全部仓库，并把对话与轮次保存在 SQLite 中。
- 每一轮都有自己的轨迹、执行记录、流式回复与按请求记录的有界上下文快照；工作区包含上下文与轨迹检查器、只读 Git 图谱、文件浏览器与对话记录。
- 对话可以读取仓库与 GitLab，并在用户明确要求时通过受约束的工具执行 GitLab 写操作；Git 工具集限定在对话工作区与本地镜像内。
- 命令仅在开启执行环境后通过绑定到会话的 `run_command` 工具或技能的 `run_skill_command` 固定命令运行；技能附带的其它文件不会自动执行。
- Prometheus 指标与存储清理控制台用于运维。

Webhook 驱动的任务事件（审查、聊天、解释、修复、Issue 实现）不在当前阶段内，延期设计见 [ROADMAP.zh_CN.md](ROADMAP.zh_CN.md)。

从[快速开始](https://axetroy.github.io/Corvex/zh-CN/guide)入门，或查看[配置参考](https://axetroy.github.io/Corvex/zh-CN/configuration)、[架构说明](https://axetroy.github.io/Corvex/zh-CN/architecture)和[运行与运维](https://axetroy.github.io/Corvex/zh-CN/operations)。

## 快速开始

需要 Node.js 26.12.1。

从 npm 安装（全局）：

```sh
npm install -g @axetroy/corvex
corvex server
```

或免安装直接运行：

```sh
npx @axetroy/corvex server
```

从源码构建（pnpm 12.4.1）：

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start
```

不再有配置文件：存储默认位于 `~/.corvex`（数据库 `~/.corvex/state/corvex.db`），监听地址为 `0.0.0.0:8080`；可选的 `CORVEX_*` 环境变量覆盖可用 `pnpm start -- --env .env` 从 dotenv 文件加载。在 `/setup` 安装页完成 GitLab OAuth 配置，然后访问 `/ops` 登录并创建对话。旧版 `./data/corvex` 与 `./data/state/corvex.db` 会在启动时一次性复制到 `~/.corvex`（标记文件 `.migrated-from-legacy`）；设置 `CORVEX_STORAGE_ROOT` 或 `CORVEX_DATABASE` 会跳过该迁移。Docker Compose、备份、保留策略与 TLS 见[运行与运维](https://axetroy.github.io/Corvex/zh-CN/operations)。

## 部署

Corvex 是单一的自托管进程，支持三种部署方式：已发布的 npm 包（`@axetroy/corvex`）、预构建的 `ghcr.io/axetroy/corvex` Docker 镜像（可配合 Docker Compose 使用），或源码构建。源码检出时，仓库根目录的 `compose.yaml` 复用了 `deploy/compose.yaml`，因此 `docker compose up -d` 可直接使用（加 `--build` 从本地构建）。三种方式、该用哪个 Compose 文件、需要挂载哪些目录，见[部署指南](https://axetroy.github.io/Corvex/zh-CN/deployment)。

## 开发

```sh
pnpm test
pnpm run lint
pnpm run typecheck
pnpm run build
```

Corvex 的所有 GitLab API 与 Git 网络操作都使用当前登录用户的 OAuth 令牌，没有共享的读/写令牌；GitLab 写操作仍需要用户明确要求。不可信代码不会被执行。

## 开源许可

Corvex 是**源码可见（source-available）**软件，**不是开源软件**。采用 [PolyForm Noncommercial License 1.0.0](LICENSE)（`PolyForm-Noncommercial-1.0.0`）。

核心条款：
- **仅限非商业用途。** 任何非商业目的均获许可——个人学习、研究、业余项目，以及慈善、教育、公共研究、公共安全/卫生、环境保护或政府机构的使用。
- **未经授权不得商业使用**，商业使用需另行取得许可。
- 可为许可的（非商业）目的**使用、修改和分发**副本，并须向任何接收者转交本条款及 `Required Notice:` 行。
- 软件按**现状**提供，不附带任何担保；许可方不对损害承担责任。
- 不得转授权或转让许可；授予专利许可，但若你主张本软件侵犯专利，专利许可立即终止。

## 致谢

Corvex 默认使用 [acp-kernel](https://github.com/ranxianglei/acp-kernel) 进行上下文压缩。该项目采用 MIT 许可并附加署名条款，本声明即为其署名。
