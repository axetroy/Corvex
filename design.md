# Corvex 架构设计

## 架构决策与状态

**目标架构与当前实现：单一 TypeScript 应用，以 Pi TypeScript SDK 作为 Agent 运行时。**

Corvex 是一个可自行部署的 GitLab 协作代理。用户在运维控制台创建绑定到某个仓库分支与固定 SHA 的持久对话，并在对话中让 Agent 查看仓库、分析 GitLab 资源、修改文件、操作本地 Git 以及按明确要求写入 GitLab。系统验证登录身份，把每轮对话持久化，并把轮次固定到服务端解析的分支头 SHA。

Webhook 驱动的合并请求任务事件（review / chat / explain / fix / implement）已完整移除并记录在 [ROADMAP.zh_CN.md](ROADMAP.zh_CN.md)，当前阶段不实现。

## 目标与非目标

### 目标

- 使用 Pi 处理 Agent 循环、模型和会话生命周期、自定义工具与 Skills；不重复实现这些运行时能力。
- 将产品作为单一 Node.js 应用部署，只有一个 `server` 进程模式；对话轮次在该进程内执行，共享同一个 SQLite 数据库和 Git 存储。
- 保留持久化对话与轮次、取消、审计、Token 用量统计和可观测性。
- 将每一轮固定到服务端解析的分支头 SHA，并在该对话常驻的 detached worktree 中执行。
- 将权限控制、工具边界和 GitLab 写操作的授权判断保留在可信的 Corvex 代码中，不交由 Agent 决定。
- 对话统一为可读可写（`ConversationMode` 当前仅有 `gitlab` 一种模式）：可读取仓库与 GitLab、在用户明确要求时写入，并通过 `src/agent/git/` 的纯 Git 命令工具集操作当前 worktree（status/log/diff/show/branches/clone/branch/checkout/pull/merge/commit/push/rebase/cherry_pick/revert）。工具固定到本会话的项目、worktree 与本地镜像：不接受任意 URL/远端，也不提供强制推送。轮末自动保存把改动写入 `refs/conversations/<id>`，它是类似 stash 的本地存档，信息通用且永不发布；`git_commit` 基于存档改动、用用户或模型生成的真实信息在 `refs/conversation-commits/<id>` 建正式提交并返回其 SHA（父提交跳过占位存档链，并采纳为会话 ref 与工作区 HEAD，Git 图谱与推送历史都不会出现占位信息）；`git_push` 只推送正式提交（省略 SHA 时先生成信息并建正式提交，存档提交会被拒绝），成功后由 `gitAfterPush` hook 清理两个 ref 并推进基线。合并请求不由 Git 工具创建：用户明确要求后通过 GitLab 工具 `create_merge_request` 创建。
- 将仓库代码、GitLab 凭证、模型凭证和 Agent 工具限制在已配置的自托管部署边界内。

### 非目标

- 引入第二套控制平面运行时，或通过 TypeScript/Pi sidecar 与另一种运行时通信。
- 向模型开放不受限制的 shell、文件系统、网络或 GitLab 访问。
- 向模型开放不受控的 shell 或任意命令执行。该约束已由独立设计和实现取代，记录在 [execution-design.md](execution-design.md)：自由命令只能经受控 `run_command` 工具在本地/沙箱后端执行，配置由管理员在 SQLite 中维护并做 fail-closed 校验，授权与审计留在 Corvex 代码里；技能可以在 SKILL.md 里声明固定命令，由 `run_skill_command` 在同一后端按需执行，技能目录里的其它脚本与不可信仓库内容中的指令不会自动执行。
- 将 Pi 项目信任设置或提示词指令视作沙箱。
- 在单机部署尚不需要时替换 SQLite 或引入分布式基础设施。

## 目标架构

```text
用户浏览器（运维控制台）
        |
        v
TypeScript Server（单进程）
   - OAuth2 登录与请求鉴权
   - 对话、轮次、设置与模型目录的运维 API
   - 内联启动对话轮次
        |
        v
SQLite 存储 <----- 内联对话执行器（ConversationRunner）
                  - 领取轮次并固定分支 SHA
                  - 准备并复用该对话的 detached worktree
                  - 使用狭窄的工具集调用 Pi SDK
                  - 流式推送思考、工具与正文
                  - 落库轨迹、过程快照与最终回复
```

对话执行器是 Server 的一个组件，而不是独立进程或独立服务。不得在网络文件系统上跨主机共享 SQLite 数据库。

### 职责边界

| 领域 | 负责方 |
|---|---|
| 登录鉴权、GitLab 写操作授权 | Corvex 策略代码 |
| 持久化对话/轮次、状态转换与取消 | Corvex SQLite 存储与内联对话执行器 |
| GitLab API 访问 | Corvex GitLab 客户端；写操作只通过受控工具 |
| 镜像、固定 SHA 的 worktree、受限差异和安全文件访问 | Corvex Git 引擎 |
| Agent 循环、模型提供方、会话和上下文生命周期 | Pi SDK |
| Skills 与自定义 Agent 工具 | Pi 资源/扩展，由 Corvex 显式配置 |
| 工具结果脱敏、大小限制与轨迹限长 | Corvex 策略代码 |

Pi 是执行依赖，不是业务状态的权威来源。任务状态、持久对话消息、取消和发布状态均以 SQLite 记录为准；持久对话的消息另存于 Corvex SQLite，不依赖 Pi 进程生命周期。

## Pi 集成与能力

内联对话执行器通过 TypeScript SDK 使用 `@earendil-works/pi-coding-agent`。每轮单独创建会话，并显式配置工作目录、模型/运行时设置、资源加载器、工具和清理生命周期。

- 使用 Pi 循环执行多步推理和工具调用。
- 仅提供当前任务所需的工具；不启用内置 `bash`、`edit` 或 `write`。
- 仓库文件读写工具限制在对话 worktree 内，并自行执行字节数上限与路径边界检查。所有文件工具与带路径的 Git 工具统一使用虚拟路径协议（`worktree://`、`upload://<id>/`、`skill://<alias>/`），纯相对路径按 worktree 处理；宿主机绝对路径一律拒绝，也不出现在工具 schema、错误或轨迹中。
- 仅从 Corvex 管理的可信目录发现 Skills。Skills 提供指令，不提供访问控制。
- 订阅 Pi 事件用于流式展示、日志和指标，但默认不得记录源代码、提示词、凭证或完整工具负载；轨迹数据在 `src/store.ts` 统一脱敏并限长。

Pi 工具和扩展以 Server 进程的操作系统权限运行。Server 应使用专用低权限用户，仅挂载所需 worktree 和数据，使用权限范围受限的凭证，并配置容器及网络限制。提示注入防护有帮助，但不能视作安全边界。

#### 虚拟路径协议

`src/agent/fs/virtual-path.ts` 是唯一的协议入口，读写与 Git 工具共用：

| URI | 目标 | 说明 |
|---|---|---|
| `worktree://<相对路径>` | 本会话 worktree | 纯相对路径等价；写工具返回值也用该前缀 |
| `upload://<附件ID>/<文件名>` | 本轮上传附件的独立只读目录 | 仅本轮有效，跨会话不可达 |
| `skill://<别名>/<相对路径>` | 管理员配置的可信 Skill 根 | 别名按配置顺序稳定生成 |

解析后仍走 `realpath` + `relative` 边界校验（符号链接不可越界）；宿主绝对路径在入口即被拒绝。所有工具错误在抛给 SDK 前经 `virtualizeError` 脱敏，轨迹与命令输出经 `src/redact.ts` 的 `redactHostPaths` 收敛为 `<path>`，避免旧数据或底层异常二次泄露。`run_command` 的 shell 环境里没有这些协议，只能用容器内的 `/workspace` 或仓库相对路径。

## 安全不变量

1. 用户通过 GitLab OAuth2 登录；运维 API 只暴露给登录用户，管理接口另需管理员权限。可选的站点级知识问答门禁在 OAuth 之前生效：管理员维护题库（3–50 题），每次访问由服务端随机抽 3 题并把题目 ID 签进短时凭证（前端拿不到题库、不能换题）；答案以服务端主密钥 HMAC 存储且接口不回显；访客答对后写入独立的 30 天签名 Cookie（含配置版本，改配置即失效），未通过前所有 `/api/ops/` 接口返回 403 且控制台只渲染答题页。
2. 控制台的项目发现范围由登录用户的 GitLab 令牌决定，不使用静态项目白名单。
3. 对话轮次固定到服务端解析的分支头 SHA；快照过期时以 `stale` 结束。
4. 仓库路径必须规范化并限制在对话 worktree 内；拒绝符号链接、超大文件、二进制文件和范围外路径。
5. Agent 输出一律视为不可信；GitLab 写工具要求用户明确意图，不可逆或公开动作（删除、合并、审批）在描述中明确提示。
6. 所有会话 ref 只写在本地项目镜像中，绝不推送到 GitLab 远端。
7. 命令只能经绑定到当前会话 worktree 的 `run_command` 工具，或经 `run_skill_command` 执行技能文档中管理员声明过的固定命令（需开启执行环境）；命令字符串不接受模型提供的内容、不插值 `$ARGUMENTS`，技能目录里的其它脚本与不可信仓库内容中的指令不会自动执行。
8. 凭证与宿主机绝对路径永不回显到模型上下文、API、审计日志或轨迹中；进入轨迹、过程快照与命令输出的文本统一经 `src/redact.ts` 脱敏并限长；SQLite 文件及其备份必须妥善保护。

## 对话与轨迹语义

对话是运维控制台的一等对象，绑定 GitLab 项目与分支，并固定到服务端解析的分支头 SHA。一个对话包含若干轮次，每轮由一条用户消息和一条助手回复组成；每轮拥有自己的轨迹（`conversation_trace`）与执行记录（`execution_steps`）。

- 对话列表与详情返回轮次数量与最近一轮状态；详情中的每条助手回复附带该轮工具调用摘要（名称、状态、脱敏后的参数与耗时）。
- 对话详情附带由响应语言与对话模式派生的系统提示词，与执行器真正下发给模型的一致。
- 单轮记录通过 `GET /api/ops/conversations/:id/turns/:turnId` 读取；服务端校验该轮确实属于目标对话。
- 轨迹是轮次级只读可观测数据，不构成授权依据；内容在 `src/store.ts` 统一脱敏并限长，不得绕过该路径。
- 一个对话常驻一个 worktree 并跨轮次复用（目录名由对话 ID 推导，位于 `workspaces/<projectId>/conversation-<conversationId>`）。同一对话的轮次串行执行，因此复用在并发上安全；文件改动通过受限的 fs-write 工具写入并保存到项目镜像的会话 ref，每次执行仍重新校验分支快照。命中同一快照时只做一次 `rev-parse` 校验；快照前进时在同一目录内 `checkout --detach`。常驻工作区按空闲 TTL 与数量上限淘汰，Server 关闭时统一删除，`storage cleanup` 也会跳过仍有在途轮次的对话。

## Git 快照的懒加载

镜像（`mirrors/<projectId>.git`）是持久复用的对象库。固定提交不可变，因此只要镜像里已有目标 SHA，就不需要联网刷新远端：`prepareConversationWorkspace` 先做一次 `cat-file -e`，命中即跳过 fetch；缺失时才按 SHA 定向抓取。需要导出补丁或查看提交时同样先查本地。这既保留了「每轮固定到不可变 SHA」的不变量，也去掉了每次执行多余的远端往返。

## 对话轮次生命周期

轮次状态为 `queued -> running -> completed`，并可进入 `failed`、`timed_out`、`budget_exhausted`、`stale` 或 `cancelled` 终态。存储层校验状态转换。运行期间由 Server 内联执行，取消请求通过 SQLite 标记并在工具边界检查。空闲超时在模型活动后续期，另有可选墙钟硬顶；循环或任务预算命中硬阈值时直接熔断，以 `budget_exhausted` 收尾。会话条目在成功、失败与取消时都落盘；进程重启把执行中的轮次重置为 `queued` 并重放，复用已保存的 `tool_use/tool_result` 链，对应 worktree 不清理。外部副作用（GitLab 写入、已推送提交）不可回滚，发布失败不自动重试。多步任务可用 `record_goal` 写入可测试的验收条件，轮末由全新上下文的验收器按工具证据与工作区改动核对；未通过时显式标注，模型自述不算完成。目标验收通过后保留完成状态供状态展示，但不再用于后续轮次验收；下一次记录不同或重新启用的目标会重置对应续跑状态。

## 会话反馈与诊断导出

用户通过右下角悬浮机器人按钮提交 BUG 反馈时，会话页会固定记录当时的会话 ID、当前轮次 ID、提交用户 ID 与反馈正文；非会话页走同一面板但不绑定会话与轮次。所有反馈写入 `conversation_feedback`，该表不使用外键，空会话 ID 表示全局反馈。反馈只做诊断，不修改会话内容、不改变轮次状态，也不作为授权依据；会话删除与保留期裁剪必须显式清理对应反馈行。

管理员在 `#/admin/feedback` 分页查看、按状态筛选、更新处理状态与备注，并可下载一份 Markdown Issue（`.md`）作为诊断包，直接交给 Agent 继续处理。Issue 由 `src/app/feedback-export.ts` 统一构造：上半部分是反馈上下文（会话、轮次、项目、分支、基线、提交人等），下半部分是逐轮的请求、助手回复、轨迹与执行步骤；所有文本字段重新经 `src/redact.ts` 脱敏，单字段限长、每段最多 500 条、总量上限 8 MiB，超限在文件内标记 `truncated`。导出接口只在管理员命名空间注册，绝不携带用户令牌、宿主绝对路径或完整数据库内容；管理员仍须把导出文件当作含提示词与源码的敏感数据保管。

## TypeScript 项目结构

```text
src/
  cli.ts
  store.ts            # SQLite schema、存储与指标
  model.ts            # 共享领域类型
  execution.ts        # 执行步骤追踪助手
  config/             # 启动默认值、环境变量覆盖与运行时设置（无 YAML 配置文件）
  app/                # HTTP 服务端与内联对话执行器生命周期
  app/http/           # Fastify 路由、鉴权与控制台静态资源
  gitlab/             # REST 客户端
  git/                # 镜像、worktree、提交图与补丁导出
  agent/              # Pi 会话工厂、提示词与受控工具集
test/
  unit/
```

控制台样式通过 PostCSS 编译：`postcss.config.mjs` 与 `src/app/ui/vite.config.ts` 都启用了 `postcss-nesting`，允许用标准 `&` 嵌套把重复的长祖先选择器收拢到父规则内；编译产物仍是扁平选择器，Ant Design 覆盖所需的优先级不变。

HTTP 层使用 Fastify，路由按系统检查、认证、运维 API 和控制台静态资源拆分在 `src/app/http`；`CorvexServer` 只保留生命周期、内联对话轮次与清理任务。应用级扩展点由 `tapable` 提供（见 `src/app/hooks.ts`）：启动/关闭、认证用户解析、设置生效、对话轮次前后、每次模型请求前的上下文快照（`contextSnapshot`）与会话删除时的资源清理（`conversationDelete`）都有钩子；默认行为同样注册为 tap，后续功能可追加 tap 而无需修改主流程。上下文采集扩展只产出有界快照，落库是默认 tap；会话删除的三个入口（两个 DELETE 路由与保留裁剪）都触发 `conversationDelete`，默认 tap 先释放 Git 资源再清理内存状态，数据库记录在全部 tap 成功后才删除。选择 Fastify 是因为它在不引入 ORM 或额外中间件的前提下提供成熟的路由、请求体上限和钩子机制，同时仍允许 SSE 直接写原生响应。信号、进程管理、SQLite 和文件系统操作继续使用 Node.js 内置能力。外部依赖保持精简，主要用于 Pi、HTTP 框架和测试。`yauzl` 用于流式读取导入的技能 ZIP（限制包体 10 MiB、解压总量 25 MiB、文件数 1000，拒绝路径穿越与符号链接）；没有「技能包」概念，导入时先预览来源里的全部技能（默认全选），用户勾选后只把选中的技能写到磁盘，ZIP 留作离线恢复，SQLite 不再保存技能文档或二进制。`skills-lock.json`（版本 2）按 npx skills 的规则记录来源、ref/commit 与内容哈希，支持 tracked / modified / missing / untracked 校验和从本地 ZIP 恢复；所有写操作由进程内队列加 `.skills.lock` 文件锁串行化，并以临时文件 + rename 原子替换。SKILL.md 允许在技能目录的子路径，按 npm skills 的规则递归发现（跳过点目录与 node_modules），技能目录里的脚本、参考文档等文件按原样保留；哈希覆盖整个目录。托管技能根同时进入 Pi 的资源发现与 `skill://` 只读根；因为本实现隐藏了内置 `read`/`bash` 工具、Pi 不会自动生成技能目录，Corvex 自行把 `name`/`description`/虚拟 `skill://` 位置写入系统提示词的 `<available_skills>` 段，模型用 `read_file` 按需读取正文。`disable-model-invocation` 让技能只可由用户斜杠调用，`user-invocable: false` 让它只可由模型调用。技能分两层：全局技能在 `<storage.root>/skills/`，由管理员通过 `/api/ops/admin/skills*` 维护；个人技能在 `<storage.root>/user-skills/<userId>/`，仅本人通过 `/api/ops/me/skills*` 维护，各有独立锁文件；个人技能界面在前台「用户设置」页，不占用管理员设置页。`SkillRegistry` 按会话拥有者合并两层视图：同名时全局优先，个人以 `me:<name>` 命名空间共存；userId 只取服务端身份并做路径白名单校验，技能查询一律绑定用户，禁止跨用户读取。`undici` 也是运行时依赖：Pi SDK 的模型请求默认走 Node 内置 fetch，其 300 秒 `headersTimeout` 无法被 `agent_request_timeout` 覆盖，模型服务迟迟不返回响应头时会在 5 分钟后超时；Pi 的 OpenAI 兼容适配器接受注入 `fetch`，因此用 `undici.Agent`（`headersTimeout`/`bodyTimeout` 设为 `agent_request_timeout + 5s`，比 Corvex 的空闲超时略晚，确保由后者上抛 `TimeoutError` 而不是 undici 的 `HeadersTimeoutError`/`BodyTimeoutError` 把轮次归为普通 `failed`）加同包 `undici.fetch` 注入，避免 dispatcher 版本不匹配。`agent_request_timeout` 是随响应头、正文、思考与工具活动续期的单次请求空闲超时；请求结束（含工具执行、SDK 自动重试间隙）即释放计时器，`timeoutAfter().dispose()` 不可逆，避免旧计时器误中止整轮。`agent_response_stall_timeout` 是整轮无输出看门狗（工具执行期间暂停），两者以先到者为准（默认 180 秒先于 300 秒触发）且统一以 `TimeoutError` 归入 `timed_out` 终态；两者都不设整段生成时长的硬顶，总时长硬顶由可选的 `agent_session_max_wall_time` 控制，避免慢模型持续输出时被误判为超时而中断整轮。

上下文治理统一由 `acp-kernel` 承担主动压缩，旧的内置压缩路径与兼容开关已全部移除；SDK 近窗口压缩仅作安全网——PiAgent 在每轮开始前用真实 token 计数调用内核一次，改写将要注入的历史消息（不再按每次模型请求重复处理），模型用 `compress` 工具折叠区间，状态与内容缓存按会话存入 SQLite 的 `conversation_acp_state`，带模型/窗口指纹（不匹配即失效），派生会话不复制状态而是按历史重建，同会话的读改写由进程内锁串行化；折叠成功时写入 SDK 原生 `compaction` 检查点并把摘要回传为 `compactionSummary`，让跨轮滚动摘要与恢复边界直接复用，不再重复调用模型。`acp-kernel` 是零运行时依赖的纯算法库（MIT + 附加署名条款，署名在 README），只负责编排、不调用模型也不落盘；摘要仍由 Corvex 的模型生成并先脱敏。内置近窗口压缩保留为安全网，跨轮滚动摘要与会话恢复边界不变；内核异常一律 fail-open，不阻断请求。新增该依赖是因为自研压缩的触发/状态机与内核重复，且内核可独立替换；代理层保留在 `src/agent/context-engine/acp/`，不把第三方代码扩散到 Pi 会话与 Runner。

## 配置与运维

不再有 YAML 配置文件，也没有 `init`、`check-config`、`--config` 或 `--for`。启动默认值固定为存储根目录 `~/.corvex`、数据库 `~/.corvex/state/corvex.db`、监听 `0.0.0.0:8080`；少量 `CORVEX_*` 环境变量（含 `CORVEX_EXECUTION_*`）作为唯一的启动覆盖来源，并可用 `--env <path>` 从 dotenv 文件加载。首次安装的 `/setup` 页面填写 GitLab OAuth Application 并写入 SQLite；用户令牌加密密钥也在首次启动时生成并保存在 SQLite。运行时设置（模型供应商、响应语言、预算、工具开关、GitLab 连接、保留策略等）写入 `runtime_settings`，模型供应商与密钥、OAuth 凭据、执行环境分别由 SQLite 的对应表/设置维护，数据库是唯一来源；`/api/ops/settings` 返回 `configPath: null`。日志中不得包含密钥。

必须保留以下能力：

- `server`、`backup`、`storage cleanup` 与 `context-report` CLI 能力，支持 `--env` 加载 dotenv。`backup --database` 可省略，默认 `~/.corvex/state/corvex.db`。
- `/healthz`、基于数据库状态的 `/readyz` 和 Prometheus `/metrics`。
- Docker Compose 的单 server 服务、非 root 用户、只读容器根文件系统、移除不必要的 capabilities、资源限制，以及持久化 SQLite/Git 卷。
- 数据保留策略、SQLite 在线备份/恢复流程，以及 dry-run 优先的 Git 存储清理。

运维控制台使用 React 渲染，源码位于 `src/app/ui`，由 Vite 在构建阶段打包到 `dist/app/ui`；Server 只按 `/ops/assets/<file>` 白名单提供构建产物。控制台以对话为核心：发现项目、绑定分支、固定 SHA、保存每轮消息与轨迹，并提供只读 Git 图谱、文件浏览与执行记录。助手回复按 Markdown 渲染并提供复制操作。

React、React DOM、Vite、antd、`@ant-design/x`、`@ant-design/x-markdown`、`react-router-dom`、`react-icons`、`monaco-editor`、`highlight.js` 与 `react-resizable-panels` 均被打包进 `dist/app/ui`，属于构建期依赖，不进入运行时依赖。`mermaid` 也只在 `dist/app/ui` 中按需加载（仅当回复含 mermaid 围栏），用于渲染流程图；其输出 SVG 的主题样式需要页面 nonce 才能通过 CSP。控制台路由选择 `react-router-dom` 的 `HashRouter`：Server 只提供 `/ops` 单页，`#/...` 让深链与刷新无需服务端重写；页面状态序列化集中在 `src/app/ui/lib/routing.ts` 的纯函数中。

运行环境必须包含 Git。SQLite 由 Node.js 26.12.1 内置的 `node:sqlite` 模块提供。Docker 构建使用锁定的生产依赖，构建 TypeScript，并在 Node.js 26.12.1 上运行编译后的应用。版本标签发布会在 CI 检查通过后构建多架构 GHCR 镜像并创建源码 Release。

## 迁移记录

TypeScript 迁移已完成。Webhook 驱动的任务事件路径随后完整移除，延期设计见 [ROADMAP.zh_CN.md](ROADMAP.zh_CN.md)。当前单一运行时只保留对话执行路径。

任何阶段都不得为简化而削弱授权或安全约束。存储层由 `ensureSchema()` 建立唯一的 SQLite schema。

## 完成标准

- TypeScript 实现所有对话、鉴权、工具边界、GitLab 写授权、Token 统计、指标、数据保留和备份能力。
- 测试覆盖正常路径与异常输入、过期快照、取消和无效模型输出。
- CI 中 `pnpm install --frozen-lockfile`、lint、typecheck、单元/集成测试和生产构建均通过；Docker server 与 server 模式均可成功启动。
- 部署与配置文档仅描述 TypeScript/Pi 运行时。
- 生产构建和部署使用单一运行时，不再保留被替代的源码或发布路径。

## Pi 参考资料

- [Pi SDK](https://pi.dev/docs/latest/sdk)
- [Pi Agent 循环](https://pi.dev/docs/latest/how-pi-works)
- [Pi Skills](https://pi.dev/docs/latest/skills)
- [Pi RPC 与 CLI 集成](https://pi.dev/docs/latest/cli-integration)
- [Pi 安全](https://pi.dev/docs/latest/security)
