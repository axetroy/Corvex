# 快速开始

Corvex 是面向 GitLab 的自托管代码协作代理，唯一运行模式是 `server`（单进程：HTTP 服务 + 内联对话执行）：

- **Server** 提供运维台与 API，通过 GitLab OAuth2 认证每个用户，发现该用户可见的项目，并在进程内通过 `ConversationRunner` 执行每一轮对话。
- **内联对话执行器** 领取轮次、固定仓库分支头 SHA、复用对话专用的 detached worktree、运行一个 Pi SDK 会话，流式返回过程并持久化轨迹与最终回复。

对话是运维台里唯一的一等对象。服务跑起来后，继续阅读[使用运维台](./console)与 [Agent 能力](./capabilities)；设计细节见[架构与工作流程](./architecture)和[配置参考](./configuration)。

## 环境要求

- 从源码运行需要 Node.js 26.12.1 和 pnpm 12.4.1；使用 `pnpm install --frozen-lockfile` 按锁文件安装依赖。
- Server 需要出站访问 GitLab API（OAuth、项目与分支发现、仓库抓取）和模型 API；用户浏览器需要能访问 `/ops`。不需要入站 Webhook 地址。
- Server 主机需要 `git` 可执行程序；项目提供的 Docker 镜像已安装 Git。
- 需要一个 OpenAI 兼容的 Chat Completions 接口及 API Key；Agent Runtime 由 Pi SDK 提供。
- SQLite 数据库和 Git 镜像目录必须位于重启后仍保留且可写的存储中。
- 用户在 GitLab 中需要一个 OAuth Application（用于运维台登录）；项目可见范围由登录用户自己的 GitLab 令牌决定。

## 1. 准备存储与密钥

构建应用：

```sh
pnpm install --frozen-lockfile
pnpm run build
```

Corvex 没有配置文件，也不需要 `init` 步骤。存储默认位于 `~/.corvex`，SQLite 数据库为 `~/.corvex/state/corvex.db`，监听地址为 `0.0.0.0:8080`。少量 `CORVEX_*` 环境变量可覆盖这些启动值；`--env <path>` 从 dotenv 文件加载它们（相对路径以当前工作目录为基准，进程中已有的变量优先）：

```sh
# 可选启动覆盖；设置页保存的值优先。
# CORVEX_LISTEN=0.0.0.0:8080
# CORVEX_STORAGE_ROOT=/var/lib/corvex
# CORVEX_DATABASE=/var/lib/corvex/state/corvex.db
# CORVEX_GITLAB_BASE_URL=https://gitlab.example.com

pnpm start -- --env .env
```

其余配置——模型供应商与密钥、GitLab OAuth、预算、工具开关与保留策略——都保存在 SQLite 中，并在运维台维护。启动时不需要 GitLab PAT、OAuth 凭据或模型 API Key。不再需要共享 GitLab 读/写令牌：所有 GitLab 操作都使用当前登录用户的 OAuth 令牌。所有配置项及边界值请参阅[配置参考](./configuration)。

> **升级旧版本：** `./data/corvex` 与 `./data/state/corvex.db` 中的数据会在 CLI 启动时一次性复制到 `~/.corvex`，并以 `.migrated-from-legacy` 标记。设置 `CORVEX_STORAGE_ROOT` 或 `CORVEX_DATABASE` 会跳过迁移，由你自己管理路径。

## 2. 启动 Server

```sh
pnpm start
```

不带子命令时 CLI 直接启动单进程 Server（`pnpm start -- server` 与之等价）。它在同一进程内提供 HTTP 服务并内联执行对话。默认监听 `0.0.0.0:8080`。对公网提供服务时应通过 HTTPS 暴露，并使用适当的网络访问控制；不要将服务直接暴露给不可信网络。

## 3. 配置 GitLab OAuth 与登录

首次访问 `/ops` 会跳转到 `/setup` 安装页。在此填写 GitLab 实例地址，以及 OAuth Application 的 Application ID、Secret 和回调地址（例如 `https://corvex.example.com/auth/gitlab/callback`，需与 GitLab 应用中登记的一致）。这些值保存在 SQLite，可在「设置 → GitLab 配置」中修改；不需要环境变量。用户令牌的加密密钥在首次启动时生成并保存在数据库中。

每个用户使用自己的 GitLab 账号登录；运维台只展示该用户令牌可见的项目，没有静态项目白名单。

## 4. 发起第一场对话

登录运维台后新建对话：先用带搜索的仓库选择器挑选项目，再选择分支。Corvex 在服务端解析并固定该分支的头 SHA，这一固定快照贯穿整场对话。完整的工作区导览、输入框与技能见[使用运维台](./console)。

## 5. 配置模型

在管理后台的「设置 → 模型」中管理模型供应商：每个供应商保存名称、Base URL 与 API Key，并在其下维护各自的模型（上下文窗口与最大输出 Token）。全局只有一个模型处于使用状态，第一个新增的模型自动激活，切换后无需重启即作用于下一轮。API Key 不会通过接口回显；密码框留空表示沿用已保存的值。模型目录为空时，才使用 `CORVEX_MODEL_BASE_URL` / `CORVEX_MODEL_NAME` 环境变量提供的启动兜底连接参数。

每个用户还有自己的**设置**页（`#/settings`），可在共享的系统级模型供应商（标有「系统」且只读）之外添加私有供应商与模型；Personal 设置中激活的模型只作用于该用户自己的对话。

## 延期特性

Webhook 驱动的事件（审查 / 聊天 / 解释 / 修复 / Issue 实现）已整体移除，记录在 [ROADMAP.zh_CN.md](https://github.com/axetroy/Corvex/blob/main/ROADMAP.zh_CN.md) 作为延期工作；输入框里的斜杠命令建议只是本轮模型指令，不是那些事件命令。

## 后续阅读

- 阅读[使用运维台](./console)了解工作区与日常交互。
- 阅读 [Agent 能力](./capabilities)了解工具与写入边界。
- 查阅[配置参考](./configuration)中的全部配置项。
- 按照[部署指南](./deployment)用 npm、Docker/Compose 或源码安装，并用[运行环境与运维](./operations)处理健康检查、备份、保留策略和故障排查。