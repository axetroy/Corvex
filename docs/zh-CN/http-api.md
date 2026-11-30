# HTTP 接口

Corvex 只暴露一组 HTTP 服务：健康与指标探测、GitLab OAuth2 安装/登录，以及 `/api/ops` 下的运维接口。同一个 Server 还在 `/ops` 提供运维台。全部路由定义在 `src/app/http` 的 Fastify 路由中。

## 鉴权与错误处理

- `/healthz`、`/readyz`、`/metrics`、`/api/auth/status`、`/api/setup/status` 以及 OAuth 入口/回调为公开接口。
- 运维接口需要 GitLab OAuth2 会话。每个用户的 GitLab 令牌只用于该用户的 API 与 Git 调用；服务没有共享读写 PAT。
- 设置、模型供应商、存储维护以及用户/反馈管理仅管理员可用。
- 未登录调用接口返回 `401` JSON，永不返回 302；前端据此重定向到登录或安装页。
- `/ops` 只响应 `GET` 和 `HEAD`，响应带严格的 Content Security Policy 与 `X-Robots-Tag: noindex`。
- 除非监控系统需要，否则不要公开暴露 `/metrics`；应在网络或代理层限制访问。Webhook 与事件端点已延期，见 [ROADMAP.zh_CN.md](https://github.com/axetroy/Corvex/blob/main/ROADMAP.zh_CN.md)。

## 接口列表

| 方法和路径 | 用途 |
|---|---|
| `GET /healthz` | 进程存活检查，返回 `200 ok`。 |
| `GET /readyz` | SQLite 就绪检查；数据库不可用时返回 `503`。 |
| `GET /metrics` | Prometheus 文本格式指标，仅含模型调用次数、耗时与输入/输出 Token 汇总：`corvex_model_calls_total`、`corvex_model_call_duration_seconds_sum`、`corvex_model_input_tokens_total`、`corvex_model_output_tokens_total`。 |
| `GET /auth/gitlab` | 开始 GitLab OAuth2 登录；未配置 OAuth 时返回 `503`。 |
| `GET /auth/gitlab/callback` | OAuth 回调；设置会话 Cookie 并重定向到 `/ops#/conversations`。 |
| `POST /auth/logout` | 清除会话。 |
| `GET /api/auth/status` | 公开的 200-only 状态探测，供前端路由守卫判断 `authenticated` / `oauthConfigured` / `setupRequired`。 |
| `GET /api/auth/me` | 当前登录用户；OAuth 未配置时返回带 `setupRequired` 的 401 JSON，控制台会跳到 `/setup` 而不是不可用的登录页。 |
| `GET /api/setup/status` | 是否已配置 OAuth。 |
| `POST /api/setup/oauth` | 首次安装：GitLab 地址、OAuth Client ID/Secret 与回调地址。 |
| `GET /ops` | 运维台；需要 GitLab OAuth2 登录。 |
| `GET /api/ops/overview` | 概览：对话轮次健康度、最老排队轮次时长、模型调用指标。 |
| `GET /api/ops/projects`、`GET /api/ops/projects/<id>` | 搜索当前用户可见的项目，或读取仓库信息（对话上方的信息弹窗）。 |
| `GET /api/ops/projects/<id>/branches` | 搜索项目分支。 |
| `GET /api/ops/conversations`、`GET /api/ops/conversations/<id>` | 列出持久对话（含轮次数与最近一轮状态）及消息；详情还附带派生的系统提示词。 |
| `POST /api/ops/conversations`、`POST /api/ops/conversations/<id>/messages` | 创建固定版本的可读可写对话，或排入下一轮。 |
| `POST /api/ops/conversations/<id>/archive` | 用 `{ "archived": true|false }` 归档/取消归档；列表接口支持 `archived=true|false` 过滤。 |
| `POST /api/ops/conversations/<id>/feedback` | 在会话页用 `{ "content": "..." }` 反馈 BUG；服务端记录会话 ID 与（如有）当前轮次 ID。 |
| `POST /api/ops/feedback` | 非会话页反馈；不绑定会话或轮次。 |
| `DELETE /api/ops/conversations/<id>` | 删除对话及其轮次、消息与过程记录；轮次运行中拒绝。 |
| `GET /api/ops/conversations/<id>/turns` | 读取整段对话合并后的时间线（轨迹与执行记录）。 |
| `GET /api/ops/conversations/<id>/turns/<turnId>` | 读取单轮的轨迹、执行记录与状态流转；校验轮次归属。 |
| `GET /api/ops/conversations/<id>/turns/<turnId>/checkpoint` | 读取该轮保存的检查点（提交 SHA、父提交与变更路径）。 |
| `POST /api/ops/conversations/<id>/turns/<turnId>/restore` | 把会话还原到那一刻：移动本地改动 ref，并截断其后的轮次、消息、轨迹与附件记录（需 `confirm: true`，活动轮次时拒绝）。 |
| `POST /api/ops/conversations/<id>/turns/<turnId>/fork` | 从该检查点派生新对话，把截至该检查点的轮次、消息、轨迹与附件复制到新会话；原对话不受影响。 |
| `GET /api/ops/conversations/<id>/turns/<turnId>/stream` | SSE：运行中轮次的累计助手正文（`text`）、思考（`thinking`）、工具执行（`tool`）与上下文变化（`context`），以 `done` 结束。 |
| `POST /api/ops/conversations/<id>/turns/<turnId>/cancel` | 请求取消排队或运行中的轮次。 |
| `GET /api/ops/conversations/<id>/stats` | 整段对话的用量与耗时汇总，含逐轮明细。 |
| `GET /api/ops/conversations/<id>/context`、`.../context/<seq>` | 按请求记录的上下文快照概要（不含条目预览），或单次请求的完整有界条目。 |
| `GET /api/ops/conversations/<id>/git/graph`、`/git/authors`、`/git/commit/:sha`、`/git/commit/:sha/patch` | 从项目镜像读取 Git 图谱、作者筛选、提交详情与补丁下载。 |
| `GET /api/ops/conversations/<id>/files/tree`、`/files/content`、`/files/image` | 浏览固定版本工作树（必要时回退 GitLab）与预览图片；图片响应带 `x-corvex-file-source`。 |
| `GET` / `DELETE /api/ops/conversations/<id>/changes` | 查看或删除会话改动 ref 与工作树。 |
| `GET /api/ops/storage/cleanups` | 最近的 Git 存储清理记录（CLI、每日保留与控制台）。 |
| `POST /api/ops/storage/cleanup` | 预览（`apply: false`）或执行（`apply: true`）清理；排队中/运行中的轮次受保护。 |
| `GET` / `POST /api/ops/model-providers` | 列出或新增系统级模型供应商；不回显 API Key。 |
| `PUT` / `DELETE /api/ops/model-providers/<id>` | 修改或删除供应商及其模型；`apiKey` 留空保留原值。 |
| `POST /api/ops/model-providers/<id>/models`、`PUT` / `DELETE /api/ops/model-providers/<id>/models/<modelId>` | 供应商下模型的增删改。 |
| `POST /api/ops/model-providers/<id>/models/<modelId>/activate` | 选择全局激活模型；第一个新增模型默认激活。 |
| `POST /api/ops/model-providers/test`、`POST /api/ops/model-providers/<id>/models/test` | 连接测试；结果不回显密钥。 |
| `GET` / `PUT /api/ops/settings` | 读取运行时设置的生效值，或整份替换；首次保存后 SQLite 即为唯一来源。 |
| `GET` / `POST /api/ops/me/model-providers` 及 `/api/ops/me/...` 子路径 | 当前用户私有的模型供应商、模型与激活选择；系统级供应商在此只读。 |
| `GET /api/ops/admin/users`、`PUT /api/ops/admin/users/<id>` | 仅管理员可用：列出用户；`{admin}` 授予/取消管理员，`{disabled}` 禁用/启用。禁用会清空令牌与会话，恢复后必须重新登录；管理员不能取消或禁用自己，用户需先取消管理员身份才能被禁用，且至少保留一名管理员。被禁用用户登录被拒，调用任何接口返回 401。 |
| `GET /api/ops/skills` | 所有登录用户可读的已启用对话技能（遵循 [agentskills.io/specification](https://agentskills.io/specification) 的 SKILL.md 文档）。 |
| `GET` / `POST /api/ops/admin/skills`、`PUT` / `DELETE /api/ops/admin/skills/<id>` | 管理员增删改对话技能；七个系统种子技能可编辑或停用，但不可删除。 |
| `POST /api/ops/me/skills/verify` / `/api/ops/admin/skills/verify` | 检查锁文件与磁盘一致性（`checkOnly: true` 只报告不恢复）；个人与管理端点行为相同。 |
| `POST /api/ops/me/skills/update/check` / `/api/ops/admin/skills/update/check` | 按锁文件记录的来源重新下载并比对目录哈希，只读返回每条技能是否有更新；system/manual/upload 技能不可更新。 |
| `POST /api/ops/me/skills/update/prepare` / `/api/ops/admin/skills/update/prepare` | 只根据锁文件来源准备更新预览；返回的 token 继续用现有导入端点应用。 |
| `GET` / `PUT` / `DELETE /api/ops/admin/execution` | 读取、保存或重置执行环境配置（开关、后端、沙箱/本地限额）。仅管理员可用；存 SQLite 并做 fail-closed 校验，YAML/环境变量作为文件兜底。 |
| `GET /api/ops/admin/storage` | 只读扫描 Git 镜像与会话工作树，返回大小和最近修改时间；仅管理员可用，扫描有上限，超限标记 `truncated`。 |
| `GET` / `PATCH /api/ops/admin/feedback`、`GET /api/ops/admin/feedback/<id>/export` | 管理员专属：分页反馈列表（默认未解决，可用 `status=unresolved|pending|in_progress|resolved` 筛选）、更新处理状态与备注，并下载有界 Markdown Issue（`.md`）：含反馈上下文与每一轮请求、回复、轨迹与执行记录，可直接交给 Agent。内容经 `src/redact.ts` 脱敏，仍应按敏感数据保管。 |
| `GET /api/ops/conversations/<id>/executions` | 会话内历史 `run_command` 记录（命令、后端、退出码、时间）。 |
| `POST /api/ops/conversations/<id>/turns/<turnId>/executions/<execId>/cancel` | 只停止某条正在运行的命令，不取消整轮。 |

## 轮次事件流

`GET /api/ops/conversations/<id>/turns/<turnId>/stream` 是 Server-Sent Events 接口。事件只用于展示：流不写 SQLite，回答落库后即关闭；断线时前端回退到轮询。

| 事件 | 载荷 |
|---|---|
| `text` | 累计助手正文，每次模型响应开始带 `reset` 标记。 |
| `thinking` | 累计思考文本，同样带 reset 语义。 |
| `tool` | 工具调用 ID、名称、入参、状态与有界输出。 |
| `exec` | `run_command` 的实时终端增量（输出块、退出、停止）。 |
| `context` | 有界上下文提示（id 与文本）；等待类瞬时提示由前端过滤。 |
| `interjection` | 轮次运行期间收到用户补充消息的提示。 |
| `done` | 轮次终态。 |

轮次、轨迹与上下文快照的存储方式见[架构与流程](./architecture.md)；部署与 CLI 命令见[运行与运维](./operations.md)。
