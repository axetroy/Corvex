# HTTP 接口

Corvex 只暴露一组 HTTP 服务：健康与指标探测、GitLab OAuth2 安装/登录，以及 `/api/ops` 下的运维接口。同一个 Server 还在 `/ops` 提供运维台。全部路由定义在 `src/app/http` 的 Fastify 路由中。

下面每个接口占一行，展开后可查看请求 **输入** 与响应 **输出**；默认全部收起。

## 鉴权与错误处理

- `/healthz`、`/readyz`、`/metrics`、`/api/auth/status`、`/api/setup/status` 以及 OAuth 入口/回调为公开接口。
- 运维接口需要 GitLab OAuth2 会话。每个用户的 GitLab 令牌只用于该用户的 API 与 Git 调用；服务没有共享读写 PAT。
- 设置、模型供应商、存储维护以及用户/反馈管理仅管理员可用。
- 未登录调用接口返回 `401` JSON，永不返回 302；前端据此重定向到登录或安装页。
- `/ops` 只响应 `GET` 和 `HEAD`，响应带严格的 Content Security Policy 与 `X-Robots-Tag: noindex`。
- 除非监控系统需要，否则不要公开暴露 `/metrics`；应在网络或代理层限制访问。Webhook 与事件端点已延期，见 [ROADMAP.zh_CN.md](https://github.com/axetroy/Corvex/blob/main/ROADMAP.zh_CN.md)。

## 健康与探测

<details>
<summary><code>GET</code> <code>/healthz</code> — 进程存活检查。</summary>

**输入：** 无。

**输出：** `200`，正文 `ok`。
</details>

<details>
<summary><code>GET</code> <code>/readyz</code> — SQLite 就绪检查。</summary>

**输入：** 无。

**输出：** 数据库可用时 `200`，不可用时 `503`。
</details>

<details>
<summary><code>GET</code> <code>/metrics</code> — Prometheus 文本指标。</summary>

**输入：** 无。

**输出：** Prometheus 文本，含 `corvex_model_calls_total`、`corvex_model_call_duration_seconds_sum`、`corvex_model_input_tokens_total`、`corvex_model_output_tokens_total`。
</details>

## 鉴权与安装

<details>
<summary><code>GET</code> <code>/auth/gitlab</code> — 开始 GitLab OAuth2 登录。</summary>

**输入：** 无。

**输出：** 重定向到 GitLab；未配置 OAuth 时返回 `503`。
</details>

<details>
<summary><code>GET</code> <code>/auth/gitlab/callback</code> — OAuth 回调。</summary>

**输入：** GitLab 回传的 `code` / `state` 查询参数。

**输出：** 设置会话 Cookie 并重定向到 `/ops#/conversations`。
</details>

<details>
<summary><code>POST</code> <code>/auth/logout</code> — 清除会话。</summary>

**输入：** 无。

**输出：** `200`；会话 Cookie 被清除。
</details>

<details>
<summary><code>GET</code> <code>/api/auth/status</code> — 供前端路由守卫使用的公开状态探测。</summary>

**输入：** 无。

**输出：** `200`，含 `{ authenticated, oauthConfigured, setupRequired }`。
</details>

<details>
<summary><code>GET</code> <code>/api/auth/me</code> — 当前登录用户。</summary>

**输入：** 无。

**输出：** 用户信息；OAuth 未配置时返回带 `setupRequired` 的 401 JSON。
</details>

<details>
<summary><code>GET</code> <code>/api/setup/status</code> — 是否已配置 OAuth。</summary>

**输入：** 无。

**输出：** `200`，含安装状态。
</details>

<details>
<summary><code>POST</code> <code>/api/setup/oauth</code> — 首次安装 OAuth。</summary>

**输入：** `{ gitlabBaseUrl, oauthClientId, oauthClientSecret, oauthRedirectUri }`。

**输出：** 保存成功返回 `200`；值持久化到 SQLite。
</details>

<details>
<summary><code>GET</code> <code>/ops</code> — 运维台。</summary>

**输入：** 无（会话 Cookie）。

**输出：** 运维台 HTML；需要 GitLab OAuth2 登录。
</details>

## 项目

<details>
<summary><code>GET</code> <code>/api/ops/overview</code> — 运维台概览。</summary>

**输入：** 无。

**输出：** 对话轮次统计、最老排队轮次时长与模型调用指标。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/projects</code> — 搜索可见项目。</summary>

**输入：** `q`（搜索词）、`limit`、`offset`。

**输出：** 当前用户可见项目的一页结果。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/projects/&lt;id&gt;</code> — 仓库信息。</summary>

**输入：** 路径 `id`。

**输出：** 项目名弹窗展示的仓库信息。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/projects/&lt;id&gt;/branches</code> — 搜索分支。</summary>

**输入：** 路径 `id`；`q`、`limit`、`offset`。

**输出：** 该项目分支的一页结果。
</details>

## 对话

<details>
<summary><code>GET</code> <code>/api/ops/conversations</code> — 列出对话。</summary>

**输入：** `archived=true|false`（可选过滤）。

**输出：** 对话列表，含轮次数与最近一轮状态。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;</code> — 对话详情。</summary>

**输入：** 路径 `id`；可选 `If-None-Match` 携带上次响应的 `ETag`。

**输出：** 对话、消息与派生的系统提示词，并带 `ETag`。命中 `If-None-Match` 时返回无响应体的 `304`，控制台轮询无需重读并重渲染未变化的历史。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations</code> — 创建固定版本的对话。</summary>

**输入：** `{ projectId, targetBranch, message, mode?, responseLanguage?, uploadIds? }`。

**输出：** `202`，含新建对话与首轮。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/messages</code> — 排入下一轮。</summary>

**输入：** `{ message, delivery?: "steer" | "queue" | "interrupt", uploadIds?, responseLanguage? }`。

**输出：** `202`，含投递结果（`steer` / `queued` / 新轮次）。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/archive</code> — 归档/取消归档。</summary>

**输入：** `{ archived: true | false }`。

**输出：** `200`，含更新后的对话。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/feedback</code> — 在会话页反馈 BUG。</summary>

**输入：** `{ content, turnId? }`。

**输出：** `201`，含已存储反馈（绑定会话与当前轮次）。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/feedback</code> — 非会话页反馈。</summary>

**输入：** `{ content }`。

**输出：** `201`，含已存储反馈，不绑定任何会话。
</details>

<details>
<summary><code>DELETE</code> <code>/api/ops/conversations/&lt;id&gt;</code> — 删除对话。</summary>

**输入：** 路径 `id`。

**输出：** `200`；轮次、消息与过程记录被移除。轮次运行中拒绝。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/executions</code> — 历史命令。</summary>

**输入：** 路径 `id`。

**输出：** 会话内历史 `run_command` 记录（命令、后端、退出码、时间）。
</details>

## 轮次与事件流

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns</code> — 全部轮次。</summary>

**输入：** 路径 `id`。

**输出：** 轨迹与执行记录合并成一条有序时间线。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;</code> — 单轮。</summary>

**输入：** 路径 `id`、`turnId`（须属于该会话）。

**输出：** 该轮的轨迹、执行记录与状态流转。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/checkpoint</code> — 保存的检查点。</summary>

**输入：** 路径 `id`、`turnId`。

**输出：** 检查点提交 SHA、父提交与变更路径。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/restore</code> — 还原到那一刻。</summary>

**输入：** 路径 `id`、`turnId`；`{ confirm: true }`。

**输出：** `200`；移动改动 ref 并截断其后的轮次、消息、轨迹与附件。活动轮次时拒绝。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/fork</code> — 从检查点派生。</summary>

**输入：** 路径 `id`、`turnId`；`{ message }`。

**输出：** `202`，含新对话，复制截至该检查点的历史；原对话不变。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/stream</code> — SSE 轮次事件流。</summary>

**输入：** 路径 `id`、`turnId`。

**输出：** Server-Sent Events（`text`、`thinking`、`tool`、`exec`、`context`、`interjection`、`subagent`），以 `done` 结束。见[轮次事件流](#轮次事件流)。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/cancel</code> — 取消轮次。</summary>

**输入：** 路径 `id`、`turnId`。

**输出：** `202`；排队或运行中的轮次被取消，否则 `409`。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/conversations/&lt;id&gt;/turns/&lt;turnId&gt;/executions/&lt;execId&gt;/cancel</code> — 停止单条命令。</summary>

**输入：** 路径 `id`、`turnId`、`execId`。

**输出：** `202`；只停止一条运行中的命令而不取消整轮，否则 `409`。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/stats</code> — 用量与耗时。</summary>

**输入：** 路径 `id`。

**输出：** 整段对话的用量与耗时汇总，含逐轮明细。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/context</code> — 上下文概要。</summary>

**输入：** 路径 `id`。

**输出：** 按请求记录的上下文快照概要（不含条目预览）。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/context/&lt;seq&gt;</code> — 单次请求的上下文。</summary>

**输入：** 路径 `id`、`seq`。

**输出：** 该次请求的完整有界条目。
</details>

## 变更与文件

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/graph</code> — 提交图谱。</summary>

**输入：** 路径 `id`；`limit`、作者筛选。

**输出：** 项目镜像的只读提交图，高亮固定 SHA 与会话提交。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/authors</code> — 作者。</summary>

**输入：** 路径 `id`。

**输出：** 提交图谱的作者筛选列表。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/commit/&lt;sha&gt;</code> — 提交详情。</summary>

**输入：** 路径 `id`、`sha`。

**输出：** 提交元信息与改动统计。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/git/commit/&lt;sha&gt;/patch</code> — 补丁下载。</summary>

**输入：** 路径 `id`、`sha`。

**输出：** 可直接 `git apply` 的补丁下载。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/files/tree</code> — 工作树目录。</summary>

**输入：** 路径 `id`；目录路径。

**输出：** 固定版本工作树列表（必要时回退 GitLab）；工作树被回收时返回 `409`。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/files/content</code> — 文件内容。</summary>

**输入：** 路径 `id`；文件路径。

**输出：** 工作树文件的有界文本内容。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/files/image</code> — 图片预览。</summary>

**输入：** 路径 `id`；文件路径。

**输出：** 图片字节，带 `x-corvex-file-source` 头。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/conversations/&lt;id&gt;/changes</code> — 会话改动。</summary>

**输入：** 路径 `id`。

**输出：** 会话改动 ref 与工作树差异。
</details>

<details>
<summary><code>DELETE</code> <code>/api/ops/conversations/&lt;id&gt;/changes</code> — 删除会话改动。</summary>

**输入：** 路径 `id`。

**输出：** `200`；移除改动 ref 与工作树。
</details>

## 存储

<details>
<summary><code>GET</code> <code>/api/ops/storage/cleanups</code> — 清理历史。</summary>

**输入：** 无。

**输出：** 最近的 Git 存储清理记录（CLI、每日保留与控制台）。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/storage/cleanup</code> — 预览或执行清理。</summary>

**输入：** `{ apply: false | true }`。

**输出：** 清理结果；排队中/运行中的轮次受保护。
</details>

## 模型供应商

<details>
<summary><code>GET</code> <code>/api/ops/model-providers</code> — 列出供应商。</summary>

**输入：** 无。

**输出：** 供应商及其模型；不回显 API Key。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers</code> — 新增供应商。</summary>

**输入：** `{ name, baseUrl, apiKey }`。

**输出：** `200`，含新建供应商（密钥脱敏）。
</details>

<details>
<summary><code>PUT</code> <code>/api/ops/model-providers/&lt;id&gt;</code> — 修改供应商。</summary>

**输入：** 路径 `id`；`{ name?, baseUrl?, apiKey? }`（`apiKey` 留空保留原值）。

**输出：** `200`，含更新后的供应商。
</details>

<details>
<summary><code>DELETE</code> <code>/api/ops/model-providers/&lt;id&gt;</code> — 删除供应商。</summary>

**输入：** 路径 `id`。

**输出：** `200`；供应商及其模型被移除。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers/&lt;id&gt;/models</code> — 新增模型。</summary>

**输入：** 路径 `id`；`{ name, contextWindow, maxOutputTokens, supportsVision? }`。

**输出：** `200`，含新建模型。
</details>

<details>
<summary><code>PUT</code> / <code>DELETE</code> <code>/api/ops/model-providers/&lt;id&gt;/models/&lt;modelId&gt;</code> — 修改或删除模型。</summary>

**输入：** 路径 `id`、`modelId`；`PUT` 时为要更新的字段。

**输出：** `200`，含更新后的模型或删除确认。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers/&lt;id&gt;/models/&lt;modelId&gt;/activate</code> — 选择激活模型。</summary>

**输入：** 路径 `id`、`modelId`。

**输出：** `200`；该模型成为全局激活模型。第一个新增模型默认激活。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/model-providers/test</code> · <code>/api/ops/model-providers/&lt;id&gt;/models/test</code> — 连接测试。</summary>

**输入：** 要测试的供应商/模型参数。

**输出：** 测试结果；不回显密钥。
</details>

## 设置

<details>
<summary><code>GET</code> <code>/api/ops/settings</code> — 运行时设置生效值。</summary>

**输入：** 无。

**输出：** 生效设置映射，含被覆盖键的 `updated_at` / `updated_by`，以及 `configPath: null`（不再读取配置文件）。
</details>

<details>
<summary><code>PUT</code> <code>/api/ops/settings</code> — 整份替换运行时设置。</summary>

**输入：** 完整的可编辑设置集合。

**输出：** `200`；存入 SQLite（首次保存后即为唯一来源）并作用于后续轮次。
</details>

## 个人（me）

<details>
<summary><code>GET</code> / <code>POST</code> <code>/api/ops/me/model-providers</code> — 个人供应商。</summary>

**输入：** `POST` 时为供应商字段。

**输出：** 当前用户自己的供应商；系统级供应商在此只读。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/skills</code> — 已启用技能。</summary>

**输入：** 无。

**输出：** 当前登录用户可用的已启用对话技能（遵循 [agentskills.io](https://agentskills.io/specification) 的 SKILL.md）。
</details>

## 技能管理

<details>
<summary><code>GET</code> / <code>POST</code> <code>/api/ops/admin/skills</code> · <code>PUT</code> / <code>DELETE</code> <code>/api/ops/admin/skills/&lt;id&gt;</code> — 技能增删改。</summary>

**输入：** 新增/更新时为完整 SKILL.md。

**输出：** 技能列表或已存储技能。七个系统种子技能可编辑或停用，但不可删除。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/me/skills/verify</code> · <code>/api/ops/admin/skills/verify</code> — 一致性检查。</summary>

**输入：** `{ checkOnly: true }` 只报告不恢复。

**输出：** 每条技能的锁/磁盘一致性结果。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/me/skills/update/check</code> · <code>/api/ops/admin/skills/update/check</code> — 更新检查。</summary>

**输入：** 无。

**输出：** 每条技能按记录来源的更新状态。system/manual/upload 技能不可更新。
</details>

<details>
<summary><code>POST</code> <code>/api/ops/me/skills/update/prepare</code> · <code>/api/ops/admin/skills/update/prepare</code> — 准备更新。</summary>

**输入：** 无。

**输出：** 更新预览 token，继续用现有导入端点应用。
</details>

## 管理

<details>
<summary><code>GET</code> <code>/api/ops/admin/users</code> · <code>PUT</code> <code>/api/ops/admin/users/&lt;id&gt;</code> — 用户管理。</summary>

**输入：** `{ admin }` 授予/取消管理员，`{ disabled }` 禁用/启用。

**输出：** 用户列表或更新后的用户。禁用会清空令牌与会话；管理员不能取消或禁用自己，且至少保留一名管理员。
</details>

<details>
<summary><code>GET</code> / <code>PUT</code> / <code>DELETE</code> <code>/api/ops/admin/execution</code> — 执行环境配置。</summary>

**输入：** `PUT` 时为执行环境字段（开关、后端、沙箱/本地限额）。

**输出：** 执行环境配置；存 SQLite 并做 fail-closed 校验，`CORVEX_EXECUTION_*` 环境变量只在首次保存前提供启动默认值。
</details>

<details>
<summary><code>GET</code> <code>/api/ops/admin/storage</code> — 存储扫描。</summary>

**输入：** 无。

**输出：** Git 镜像与工作树的只读扫描，含大小与最近修改时间；扫描有上限，超限标记 `truncated`。
</details>

<details>
<summary><code>GET</code> / <code>PATCH</code> <code>/api/ops/admin/feedback</code> · <code>GET</code> <code>/api/ops/admin/feedback/&lt;id&gt;/export</code> — 反馈管理。</summary>

**输入：** 列表用 `status=unresolved|pending|in_progress|resolved` 与分页；`PATCH` 用 `{ status?, note? }`。

**输出：** 分页反馈列表、更新后的报告，或下载有界脱敏 Markdown Issue（`.md`，含上下文与每一轮）。下载内容应按敏感数据保管。
</details>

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
| `subagent` | 子代理生命周期与有界活动；同 id 事件替换上一条快照。 |
| `done` | 轮次终态。 |

轮次、轨迹与上下文快照的存储方式见[架构与流程](./architecture.md)；部署与 CLI 命令见[运行与运维](./operations.md)。