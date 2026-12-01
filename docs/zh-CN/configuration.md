# 配置参考

Corvex **没有配置文件**。配置来自两个地方：

1. **SQLite（唯一来源）**——运行时设置、模型供应商与密钥、GitLab OAuth 凭据以及执行环境配置都保存在数据库中，在运维台维护（首次安装用 `/setup` 页面，之后用「设置」页）。Server 启动时会重新应用已保存的设置；运行时设置的修改立即作用于后续轮次。
2. **环境变量（启动覆盖）**——少量引导值可设置在进程环境中，或通过 `--env <path>` 从 dotenv 格式文件加载。进程中已有的变量优先于文件中的值；相对路径以当前工作目录为基准。

默认值：存储根目录 `~/.corvex`，数据库 `~/.corvex/state/corvex.db`，监听 `0.0.0.0:8080`。启动时不需要 GitLab PAT、OAuth 凭据或模型 API Key：OAuth 在 `/setup` 填写，供应商在「设置 → 模型」中添加。

CLI 形式为 `corvex [--env path] [server|backup|storage cleanup|context-report]`。没有 `init`、`check-config`、`--config` 或 `--for`；[`GET /api/ops/settings`](./http-api.md) 返回 `configPath: null`，因为不再读取任何文件。例如：

```sh
pnpm start -- --env .env
```

## 旧数据迁移

旧版本把数据放在 `./data/corvex` 与 `./data/state/corvex.db`。CLI 启动时会在一次性迁移中把它们复制到 `~/.corvex`，并写入 `.migrated-from-legacy` 标记。设置 `CORVEX_STORAGE_ROOT` 或 `CORVEX_DATABASE`、目标数据库已存在、或标记文件存在时都会跳过迁移；目标中已有的数据不会被覆盖。Docker Compose 显式设置了这两个存储变量，因此迁移会被跳过，数据留在 `corvex-data` 卷中。

## 启动环境变量

以下值是唯一只来自环境变量的启动项，其余都是 SQLite 中的运行时设置。

| 变量 | 默认值 | 用途 |
|---|---|---|
| `CORVEX_LISTEN` | `0.0.0.0:8080` | HTTP Server 的 TCP 监听地址。 |
| `CORVEX_STORAGE_ROOT` | `~/.corvex` | 项目镜像、对话 worktree、技能与附件的根目录；设置它会跳过旧数据迁移。 |
| `CORVEX_DATABASE` | `~/.corvex/state/corvex.db` | SQLite 数据库路径；设置它会跳过旧数据迁移。 |
| `CORVEX_GITLAB_BASE_URL` | — | GitLab 实例根地址的启动兜底；设置页保存的值优先。 |
| `CORVEX_MODEL_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容 API 根地址兜底，会追加 `/chat/completions`；通常按供应商在控制台配置。 |
| `CORVEX_MODEL_NAME` | — | 模型目录为空时的兜底模型名。 |
| `CORVEX_EXECUTION_ENABLED` | `false` | 设为 `true` 才允许执行后端。 |
| `CORVEX_EXECUTION_BACKEND` | `sandbox` | `sandbox` 或仅开发可用的 `local`。 |
| `CORVEX_EXECUTION_SANDBOX_IMAGE` | — | 沙箱容器镜像（启用执行且后端为 sandbox 时必填）。 |
| `CORVEX_EXECUTION_SANDBOX_SOCKET` | — | 容器运行时 socket（sandbox 后端必填）。 |
| `CORVEX_EXECUTION_SANDBOX_TMPFS_SIZE_MB` | `2048` | 会话级 `/tmp` 的大小守卫（16–4096 MiB）。 |
| `CORVEX_EXECUTION_SANDBOX_LOG_MAX_SIZE_MB` | `4` | Docker json-file 日志轮转大小（1–1024 MiB）。 |

Compose 还读取 `CORVEX_IMAGE_TAG`、`CORVEX_MEM_LIMIT`、`CORVEX_CPUS`、`CORVEX_PIDS_LIMIT` 等仅用于部署的变量，详见[运行环境与运维](./operations)。HTTP 请求头读取超时与优雅关闭超时使用内置默认值（分别为 5 秒和 30 秒），没有覆盖入口。

## GitLab 与登录

运维台 `/ops` 使用 GitLab OAuth2 登录：每个用户用自己的 GitLab 账号登录，Corvex 用该用户加密保存的令牌执行控制台 API 与对话。首次访问时未登录请求会跳转到 `/setup`，在那里填写 GitLab 实例地址以及 OAuth Application 的 ID、Secret 与回调地址（例如 `https://corvex.example.com/auth/gitlab/callback`）。三个 OAuth 字段必须同时配置，保存在 SQLite 中，之后可在「设置 → GitLab 配置」中修改；密钥字段不会通过接口回显，留空表示沿用已保存值。OAuth 不需要任何环境变量。

不再提供共享的 GitLab 读/写令牌设置：所有 GitLab API 请求与 Git 网络操作都使用当前登录用户的 OAuth 令牌。运维台可见的项目范围就是该令牌可见的项目，没有静态项目白名单。每个用户还可以在自己的 `#/settings` 页面添加私有模型供应商，不会影响其他用户。

克隆地址与网页地址由生效的 GitLab 根地址加上项目的 `path_with_namespace` 派生，不使用 GitLab 返回的 `http_url_to_repo` / `web_url`：它们由实例的 `external_url` 决定，可能指向 Corvex 无法访问的地址。Git 管理器仍会校验派生地址的协议与主机是否匹配。

## 存储

存储根目录默认为 `~/.corvex`，SQLite 数据库为 `~/.corvex/state/corvex.db`；启动前可用 `CORVEX_STORAGE_ROOT` / `CORVEX_DATABASE` 覆盖。启动时 Corvex 会创建数据库父目录、镜像目录和工作区目录；运行进程必须拥有写权限。数据库和 Git 存储需要分别备份（见[运行与运维](./operations)）。

保留策略与工作树缓存都是 SQLite 中的运行时设置：

| 设置 | 默认值 | 范围 | 说明 |
|---|---:|---|---|
| `storage_retention_days` | `90` | 1–36,500 | 已结束的对话轮次、轨迹、执行记录、清理日志与每日 Token 用量的保留天数。 |
| `storage_audit_retention_days` | `365` | 1–36,500 | 审计记录的保留天数。 |
| `conversation_workspace_ttl_minutes` | `60` | 1–14,400 | 空闲对话 worktree 的存活时间（分钟）。 |
| `conversation_workspace_max` | `8` | 1–200 | 同时缓存的对话 worktree 数量上限（按最近使用淘汰）。 |
| `conversation_workspace_max_mb` | `2048` | 64–20,480 | 单个会话 worktree 的容量上限（MiB）。执行过命令的轮次结束后会扫描目录，超限只警告记录，绝不自动删除文件。 |

worktree 淘汰不会触碰仍有排队或运行中轮次的对话；空闲 worktree 被回收后，下一轮会从保存的会话 ref 重建。停机期间错过触发的单次计划任务默认标记为 `missed` 而不补跑，此行为没有覆盖入口。

## Agent、模型与上下文预算

「设置 → 模型」管理模型供应商：每个供应商保存名称、Base URL 与 API Key，并在其下维护各自的模型（上下文窗口与最大输出 Token）。全局只有一个模型处于使用状态：第一个新增的模型自动激活，切换后无需重启即作用于下一轮；每条助手回复也会记录生成它的模型。当前模型提供名称、连接地址、密钥、上下文窗口与输出上限；模型目录为空时才使用 `CORVEX_MODEL_*` 环境变量兜底。API Key 不会通过接口返回，也不会写入审计日志；密码框留空表示沿用已保存值。请保护数据库文件及其备份，因为其中包含密钥。从旧版本升级时，已保存的 `model` / `model_base_url` / `model_api_key` 运行时覆盖会自动迁移成供应商，并把原来的单表模型列表拆成供应商与模型。

每个用户还有自己的「设置」页（`#/settings`），对应 `/api/ops/me/model-providers`。系统级供应商在那里只读并标有「系统」，用户只能创建和编辑自己的供应商与模型；激活个人模型只修改该用户的选择，不影响全局模型。管理员与个人的模型管理界面都提供连接测试，且不会回显 API Key。

轮次排队时抓取的分支快照只用于判断是否过期；未发布改动的基线单独维护，只在成功发布到会话目标分支后前进，因此发布后「更改」列表会清空，同一轮可继续修改并再次发布而无需 rebase。Pi Session 不开放内建 shell、编辑或写入工具。`read_file` 只读取固定 SHA worktree 或可信 Skill 根目录中的 UTF-8 文本文件，每次最多返回 256 KiB，单行超过 4 KiB 时会截断标记；`tree` 给出有界目录骨架（最多 4 层 / 300 节点 / 24 KiB，不跟随符号链接，跳过依赖与生成目录）；`glob` 按有界文件名模式查找文件（只返回路径）；`search_text` 默认字面量匹配，可显式开启有界的 `regex` 模式；传 `context`（0–5）会让每条匹配附带带行号的代码帧（匹配行用 `>` 标记，每行最多 400 字符、所有帧合计 64 KiB），无需再调 `read_file` 就能看到上下文；`git_grep` 在固定 HEAD 的已跟踪文件中做有界字面量搜索。字面量工具 `search_text` 跳过常见依赖/生成目录，并限制文件数、总字节与匹配数。仓库文件工具拒绝仓库文件的绝对路径，只有可信 Skill 根目录允许绝对路径。GitLab 与 Git 的写工具都绑定到当前对话，`git_rebase` / `git_cherry_pick` 需要干净工作区且冲突会自动中止（`git_commit` / `git_push` 保存后会 detached 到保存的提交，工作区立即变干净，变基/合并结果在轮末同步回会话 ref；推送非快进时按 `git_sync` → `git_pull` → `git_rebase` 恢复）：Git 写操作只影响本地 worktree 与镜像：轮末自动存档写入 `refs/conversations/<id>`（类似 stash，信息通用且永不发布），`git_commit` 用用户或模型生成的真实信息在 `refs/conversation-commits/<id>` 建正式提交；明确要求时 `git_push` 把正式提交快进推到远端分支（不强制；省略 SHA 会先按改动生成信息并建正式提交，存档提交会被拒绝推送），推送成功后由 hook 清理两个 ref 并推进基线；MR 不会自动创建，由用户明确要求后调用 GitLab 工具；GitLab 写操作固定当前项目并要求用户明确意图。启用后，`web_fetch` 可通过 HTTPS 访问公网 DNS 主机及默认端口，支持 HTML、JSON（含 `+json` 供应商类型）、纯文本与 XML；会重新校验重定向，拒绝私网/保留地址与黑名单主机，对 JSON 先校验再美化输出，并限制单页字节数、文本字符数与每 Session 抓取页数；响应内容是不可信模型输入。`web_download` 由同一开关控制，可把不超过 16 MiB 的 HTTPS 二进制/大文件写入 worktree 的 `.corvex/downloads/`，复用同样的 SSRF 防护与 DNS 固定，拒绝可执行/安装器扩展名，不覆盖仓库文件，下载内容按不可信数据处理。网页抓取超时为 10 秒，压缩包与文件下载为 2 分钟；超时错误会明确写出时长（如 `web request timed out after 2m`）。`web_search` 默认同样启用，按健康度评分依次尝试已配置的后端（Tavily / Exa / You.com 可免 key；TinyFish 的 TinySearch 需要 `X-API-Key`；SearXNG 需自托管根地址）；返回限长的标题/链接/摘要，结果链接经过同样的 URL 校验，429 会转成可读提示，每轮调用次数可配置。免 key 额度有速率限制且查询会离开本机，不允许时可在运维台关闭。

上下文预算用于应对服务商「context length exceeded」错误：Corvex 在请求离开进程前裁剪历史并限制工具输出，若服务商仍报超窗，会在不携带历史的情况下再激进重试一次。工具结果在进入会话历史前按单次调用与助手轮次硬性截断；压缩预留也由同一个上界推导。折叠引擎详见[上下文管理](./context.md)。时间参数在界面以秒填写、以毫秒保存；每个字段显示运行时推导出的生效值（例如 `max_input_tokens` 由窗口推导、工具结果检查点收敛到四个工具输出轮次、压缩预留提升到安全下限），因此填写值可能与进程实际使用值不同。

## 运行时设置

可调项在运维台「设置」页维护，保存在 SQLite 的 `runtime_settings` 表（含 `updated_at` 与 `updated_by`）。控制台保存时提交全部可编辑项，此后数据库就是唯一来源，也不再提供「恢复为配置文件值」。Server 把修改记入 `audit_events`（`update_settings`，操作者为控制台用户名），并在启动时重新应用已保存的设置，因此重启不会悄悄改变界面显示的值。管理中心把上下文相关项集中在「上下文治理」菜单，详见[上下文管理](./context.md)。

| 键 | 类型 / 范围 | 说明 |
|---|---|---|
| `response_language` | `en` \| `zh-CN` | 回复语言。 |
| `auto_context_tune` | 布尔值 | 仅在本次会话的超窗重试中下调有效上下文窗口。 |
| `agent_overflow_retry_attempts` | 0–3 | 超窗后以更小窗口重试的次数；每次重新注入最近历史、滚动摘要与工具证据。 |
| `max_input_tokens` | 0–10,000,000 | 输入 Token 硬上限；`0` 表示由上下文窗口推导。 |
| `history_token_budget` | 0–10,000,000 | 请求中重新注入历史轮次的 Token 预算。 |
| `turn_tool_result_bytes` | 0–64 MiB | 单轮累计工具输出的软检查点。 |
| `compaction_reserve_tokens` | 0–10,000,000 | 为 SDK 压缩输出预留的 Token。 |
| `compaction_keep_recent_tokens` | 0–10,000,000 | 压缩时原样保留的最近 Token。 |
| `daily_token_budget` | 0–1,000,000,000 | UTC 每日 Token 预算；`0` 表示不限制。 |
| `summary_enabled` | 布尔值 | 为被裁剪的历史生成滚动摘要。 |
| `project_agents_md` | 布尔值 | 读取固定 worktree 根目录的 `AGENTS.md` 作为项目指导。 |
| `project_agents_md_max_bytes` | 1,024–262,144 | 注入项目指导的字节预算。 |
| `web_enabled` | 布尔值 | 启用只读 `web_fetch` 工具。 |
| `web_blocked_hosts` | 主机名列表 | 额外要拦截的精确主机（含子域名）。 |
| `web_search_enabled` | 布尔值 | 通过已配置的免费后端启用 `web_search`（默认免 key，可选 key；查询会离开服务器）。 |
| `web_search_max_queries` | 数字 | 每轮最多调用 `web_search` 的次数（1–50）。 |
| `git_tool_call_limit` | 0–200 | 每轮最多调用 Git 工具的次数（失败也计入）；`0` 表示不限制。 |
| `agent_submodule_allowed_hosts` | origin 列表 | 额外允许只读拉取的子模块 origin（如 `http://192.168.0.10:8080`）；GitLab 同源始终允许。 |
| `agent_submodule_host_tokens` | 密钥 JSON 对象 | 为允许的 origin 配置专用只读 token；登录用户的 GitLab 令牌绝不会发给其它主机。 |
| `reasoning_enabled` | 布尔值 | 让模型在工具调用之间推理；默认开启。 |
| `agent_request_timeout` | 1–3,600 秒 | 模型请求超时；界面以秒填写、以毫秒保存。 |
| `agent_session_timeout` | 1–86,400 秒 | 会话空闲超时，模型有活动时续期；界面以秒填写、以毫秒保存。 |
| `agent_session_max_wall_time` | 0–604,800 秒 | 单轮墙钟硬顶；`0` 表示不限制；界面以秒填写、以毫秒保存。 |
| `agent_response_stall_timeout` | 0–3,600 秒 | 模型持续无输出（响应头、正文或工具调用）超过该时长时中止本轮，空闲期间显示等待提示；`0` 关闭看门狗，默认 `180`。 |
| `task_max_rounds_hard` | 0–10,000 | 模型调用次数达到该上限即结束本轮；`0` 表示不限制。 |
| `task_max_output_tokens_hard` | 0–100,000,000 | 输出 Token 达到该上限即结束本轮；`0` 表示不限制。 |
| `max_tool_calls_hard` | 0–10,000 | 工具调用达到该上限即结束本轮；`0` 表示不限制。 |
| `subagent_max_concurrent` | 0–100 | 每轮最大并发子代理数；`0` 表示禁用委派。 |
| `subagent_max_depth` | 1–5 | 最大委派深度；`1` 表示子代理不能再委派。 |
| `subagent_output_chars` | 100–200,000 | 回传父模型的报告字符上限。 |
| `subagent_result_chars` | 100–50,000 | 对话卡片结果预览的字符上限。 |
| `subagent_patch_chars` | 100–500,000 | 写入型子代理补丁的字符上限。 |
| `subagent_max_steps` | 1–200 | 卡片保留的实时活动条数。 |
| `skill_paths` | 路径列表 | 可信技能根目录，在创建下一个会话时读取。 |
| `web_search_backends` | 后端 id 列表 | `tavily`、`exa`、`you`、`tinyfish`、`wikipedia`、`hackernews`、`duckduckgo`、`searxng`；实际按质量、成功率与延迟综合评分调度，限流后端会冷却。 |
| `tavily_api_key` | 字符串（密钥，≤200） | 可选 Tavily key，留空走 keyless；永不回显。 |
| `exa_api_key` | 字符串（密钥，≤200） | 可选 Exa key，留空走 keyless MCP；永不回显。 |
| `you_api_key` | 字符串（密钥，≤200） | 可选 You.com key，留空走 keyless MCP；永不回显。 |
| `tinyfish_api_key` | 字符串（密钥，≤200） | TinyFish key；留空则跳过 TinySearch；每天前 12,000 次免费；永不回显。 |
| `searxng_base_url` | HTTP(S) URL | 自托管且开启 JSON 的 SearXNG 根地址；留空跳过该后端。 |
| `agent_commit_trailer` | 字符串（≤200） | 会话提交末尾的署名 trailer，留空关闭，默认 `Assisted-by: AI Agent`。提交作者始终是登录用户，不是 Agent。 |
| `fallback_commit_author_name` | 字符串（≤120） | 找不到会话拥有者时的兜底作者名，默认 `Corvex`。 |
| `fallback_commit_author_email` | 邮箱（≤200） | 同一场景的兜底邮箱，默认 `no.reply@corvex-agent.com`。 |
| `gitlab_base_url` | HTTP(S) URL | GitLab 实例根地址（设置页展示生效值）。 |
| `gitlab_oauth_client_id` | 字符串 | OAuth client ID。 |
| `gitlab_oauth_client_secret` | 字符串 | OAuth client secret；留空保留已保存值。 |
| `gitlab_oauth_redirect_uri` | HTTP(S) URL | OAuth 回调地址。 |
| `storage_retention_days` | 1–36,500 | 已结束轮次、轨迹与用量记录的保留天数。 |
| `storage_audit_retention_days` | 1–36,500 | 审计记录的保留天数。 |
| `conversation_workspace_ttl_minutes` | 1–14,400 | 空闲 worktree 的存活时间。 |
| `conversation_workspace_max` | 1–200 | 缓存 worktree 数量上限。 |
| `conversation_workspace_max_mb` | 64–20,480 | 单个会话 worktree 的容量上限（MiB）。命令永不删除文件，只记录警告并在对话与存储管理页显示。 |

旧键（`model`、`model_base_url`、`model_api_key`、`context_window`、`max_output_tokens`）仅为升级兼容而读取，已由模型目录接管，不再在界面展示。当前模型与响应语言在每次请求与轮次读取，修改后无需重启即可生效。没有事件、审查、修复或 Issue 相关的运行时设置键。

## 执行环境

执行环境配置**不在** `runtime_settings` 中，而是单独保存在 SQLite 的 `execution_config` 表，由管理员在「设置 → 执行环境」维护：控制是否注册 `run_command`、后端（沙箱或仅开发的本地）、容器运行时/镜像/socket，以及资源与输出上限（含 `tmpfs_size_mb`：会话级 `/tmp` 的 16–4096 MiB 大小守卫，与输出上限无关；`log_max_size_mb` / `log_max_file` 限制 Docker json-file 日志，避免命令输出远超捕获预算时撑爆宿主磁盘）。命令通过 `bash -o pipefail` 执行，因此沙箱镜像必须提供 bash，管道中上游失败会让整条命令失败。跨命令持久的目录只有 `/workspace`、`/tmp`（按会话）和 `/corvex-cache`（按项目），其它容器路径每条命令都会重建。退出码非 0 时工具标记为失败。管理接口对整份配置做 fail-closed 校验并立即作用于后续轮次；上表的 `CORVEX_EXECUTION_*` 变量只在首次保存前提供启动默认值。设计约定见 [execution-design.md](https://github.com/axetroy/Corvex/blob/main/execution-design.md)。
