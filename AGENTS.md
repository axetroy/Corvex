# AGENTS.md

面向本仓库编码代理的准则。改动架构前先读 `design.md`，涉及命令执行读 `execution-design.md` 和 `terminal-design.md`，分代理计划见 `subagent-design.md`，计划任务实现见 `scheduled-tasks-design.md`，外部文件附件规划见 `file-attachments-design.md`。这些文档是契约，本文件只保留日常约定。

## 项目

Corvex 是自托管的 GitLab 协作 Agent，单进程 `server` 模式：Fastify 提供运维台和 API，`ConversationRunner` 内联执行对话轮次，状态存 SQLite（`node:sqlite`），代码存 Git 镜像与每会话 worktree。模型循环、工具、Skill 由 Pi SDK 驱动；授权、校验、状态与 GitLab 写入由 Corvex 负责。

## 环境与命令

- Node 26.12.1 / pnpm 12.30.1；用 `pnpm install --frozen-lockfile`，不要手改 `pnpm-lock.yaml` 或换包管理器。
- `git` 必须在 PATH；SQLite 只用内置 `node:sqlite`，不要引入数据库驱动、ORM 或查询构造器。
- 常用：`pnpm run build` / `typecheck` / `lint` / `test`；单文件用 `pnpm vitest run test/unit/xxx.test.ts`，按名用 `-t`。`pnpm dev` 本地启动。
- 提交前跑 lint、typecheck、test。CI 覆盖 Ubuntu/macOS/Windows，路径与文件处理要跨平台。

## 目录

```text
src/cli.ts         CLI 入口（server / backup / storage cleanup / context-report；--env 加载 dotenv）
src/config/        启动默认值、环境变量覆盖与运行时设置
src/app/           HTTP 生命周期、内联对话 Runner、运维台
src/app/http/      Fastify 路由、鉴权、响应封装、静态资源
src/app/ui/        React 运维台入口（App.tsx / main.tsx 与构建配置）
src/app/ui/pages/  有路由的页面（对话、设置、安装、落地页、管理后台各页）
src/app/ui/components/  无路由的可复用 UI 组件
src/app/ui/lib/    纯公共库：api、i18n、routing、格式化、主题、类型等
src/store.ts       SQLite schema、存储与轨迹
src/model.ts       共享领域类型
src/gitlab/        GitLab REST 客户端
src/git/           镜像、worktree、提交图谱、路径守卫、patch
src/agent/         Pi session、提示词、受限工具与执行后端
test/unit/         单元测试；test/fixtures/ 为 CI 配置样本
```

## 编码约定

- ESM + NodeNext：相对导入即使来自 `.ts` 也带 `.js` 后缀；类型用 `import type`。
- TypeScript `strict`：避免 `any`；HTTP body、GitLab 响应、模型输出、SQLite 行等外部数据在边界校验并用类型守卫收窄。
- 优先 Node 内置模块与标准 `fetch`。HTTP 层是 Fastify，改路由时保持现有状态码、响应体、头、auth realm 与日志键不变。新增运行时依赖属于架构决策，先在 `design.md` 论证。
- 源码注释和 JSDoc 用中文且保持真实；标识符与用户可见日志键用英文。
- 用户可见文案跟随 `agent.response_language`（`en` / `zh-CN`）。文档双语：`docs/<page>.md` 与 `docs/zh-CN/<page>.md`、`README.md` 与 `README.zh_CN.md`；行为、配置或运维变化要同步两种语言。
- 禁止在代码、配置、fixture、日志、提示词或轨迹中写密钥。轨迹、摘要、上下文快照必须走 `src/redact.ts` 的脱敏与大小上限，不要绕过。

## 运维台 UI

- 目录归属：有路由的页面放 `pages/`，无路由的可复用组件放 `components/`，纯工具、类型和常量放 `lib/`；不要在 `components/` 里留带路由的页面，也不要在 `ui/` 根目录新增工具文件。
- Ant Design v6；颜色只用 `theme.css` 里的主题变量，不写死 hex，亮色和暗色都要跟随。
- antd 运行时样式带三个 class 选择器，覆盖时至少用四个 class；portal 到 `body` 的弹层要传 `classNames.popup.root` 并声明自己的变量。
- 管理中心表格配色的唯一坐标是「Git 存储清理」列表（`.settings-cleanup-list li`，定义在 `SettingsPage.css`）：条目与表头背景 `--bg-subtle`、文字 `--text-secondary` / 12px、边框 `--border-soft`、hover `--bg-hover`、目录代码 `--primary`。统一在 `AdminConsole.css` 用 `.admin-console .admin-console-main .ant-table …` 实现，新增的管理中心表格自动继承；不要在存储、设置等页面另写表格配色。
- 页面有 nonce CSP：禁止静态 `Modal.confirm` / `message.*` / `notification.*`，改用 `Modal.useModal()` 或 `App.useApp()` 并把 contextHolder 渲染在页面内；动态 `<style>` 由 `src/app/ui/csp.ts` 盖章。
- 布局：`.app-shell` 左侧栏 + 主内容区；会话列表在左栏；工作区用 `react-resizable-panels`，不要手写拖拽；布局状态存 `localStorage`。
- 设置项 key 必须与 `runtimeSettingDefinitions` 完全一致（有测试校验）。运行时设置存 SQLite，没有配置文件；启动值来自内置默认值与 `CORVEX_*` 环境变量覆盖。
- 运行中执行中的插话属于当前轮次：带 `kind='interjection'` 的用户消息不生成顶层气泡，而是作为一段 `interjection` 过程条目插进该轮次时间线（实时 SSE 与刷新后的快照都要有）。
- 会话头部的「N 个变更文件」标签点击后切到「变更」标签；变更列表支持逐文件撤销，后端以会话 ref 的父提交为基线重建，只移除该文件，不留下反向 diff，且运行中轮次禁止撤销。
- 仓库搜索：GitLab 的 `search` 对 1-2 字符短词只返回同名项目，短词改为分页拉取可见项目后本地子串过滤；分页按 4 路并发拉取而非逐页串行。候选集在服务端按「相似度（主导）+ `last_activity_at` 活跃度 + 最近会话」综合排序，归档项目降级；排序纯函数放在 `src/app/http/ops/project-ranking.ts`，路由只负责取候选、排序和按页切片。
- 会话文件浏览只从当前 worktree 读取（`LocalFileSource`），不再回退到 GitLab 快照；worktree 被回收时返回 409 并提示先发起一轮对话。
- 聊天框底部的上下文简讯显示窗口占用与缓存命中率，不显示压缩阈值；命中率由各轮缓存 token 和 LLM 输入 token 汇总计算。助手回复的动作行也显示单轮命中率，供应商未报告缓存读写时隐藏，不显示 0%。
- Agent 可主动回查当前会话历史：`list_turns` / `get_turn` 由 Runner 注入固定 conversationId，只读已结束轮次，文本走脱敏与有界截断，内容按不可信历史数据处理；不支持跨会话读取或切换。
- 技能以磁盘为唯一来源：`<storage.root>/skills/<name>/` 加 `skills-lock.json`（npx skills 风格内容哈希与来源），SKILL.md 可在子目录、按递归发现；SQLite 不存技能文档或 ZIP；写操作必须经进程内队列 + `.skills.lock` 文件锁和原子替换。托管技能根进入 Pi 发现与 `skill://` 只读根；系统提示词自行注入 `<available_skills>` 元数据（只用虚拟 URI），模型用 `read_file` 按需读正文；`disable-model-invocation` 从模型目录隐藏，`user-invocable: false` 从斜杠菜单隐藏。技能分全局与个人两层：全局在 `<storage.root>/skills/`（管理员），个人在 `<storage.root>/user-skills/<userId>/`（仅本人，独立锁），`SkillRegistry` 按会话拥有者合并；同名全局优先，个人以 `me:<name>` 命名空间共存，任何技能查询必须绑定 userId，禁止跨用户读取。

## 架构与安全不变量（不要为省事削弱）

- 授权在 Corvex 代码里：OAuth2 登录、按用户 GitLab token、请求体限制、工具绑定会话项目与 worktree。用户请求即范围内工作的授权，不做逐步审批。
- 可选的知识问答门禁在 OAuth 之前：管理员维护题库（3–50 题、问题与提示明文、答案只以服务端主密钥 HMAC 落库且不回显），访客每次由服务端随机抽 3 题并将题目 ID 签进短时凭证（前端拿不到完整题库；可换一组题但服务端按来源 IP 限制抽题频率以防枚举题库），答对后获得独立签名 Cookie（30 天，含配置版本，改配置即失效）；未通过前所有 `/api/ops/` 接口返回 403，前端只渲染答题页。答题接口按来源 IP 限制失败次数并做指数退避（反复触发锁定：15min → 30min → 60min … 上限 24h），成功后清零；全局只检测高频扫描（15 分钟内 30 次失败）并把各来源额度临时从 5 收紧到 2 一分钟，不再一刀切封锁所有人，以减少共享出口 IP 的误伤；来源 IP 仅当直连为内网时才信任反向代理的 `X-Real-IP`。
- 每轮 pin 分支 head SHA，准备 worktree 与 GitLab 写入前复核；过期轮次以 `stale` 结束，不允许部分写入。
- Pi session 只拿本轮需要的工具：没有内置 `bash` / `edit` / `write`；自定义工具自己限制路径和字节；Skill 只是指令，不是访问控制。技能可在 frontmatter 的 `corvex-commands` 声明固定命令，由 `run_skill_command` 沿用执行后端执行；命令不接受模型传参、不插值 `$ARGUMENTS`，技能目录里的其它脚本不自动执行。
- Agent 输出不可信：GitLab 写工具绑定会话项目并标注不可逆动作；写前复核目标、revision 和取消信号。
- `run_command` 仅在 `execution.enabled` 时按轮注册，并限制在配置的后端与 worktree 内；换执行器需要单独的沙箱和授权设计。
- 子模块只读：只检出树中 gitlink 对应的 commit，URL 必须同源或管理员显式放行；用户 OAuth token 只发往配置 GitLab，第三方 host 只能用匿名或专用 token，禁止跟随重定向。fs-write 拒绝子模块路径，因为改动不会进入会话 ref。
- 轮次状态机在 `AppStore` 强制执行（`queued → running → completed`，另有 `failed` / `stale` / `cancelled`）；失败不自动重试，因为 GitLab 写入结果可能不确定。
- 配置按角色校验；启动不需要 GitLab 凭据，因为 API 与 Git 调用都用登录用户 token。
- 分支/ref 名称允许 Unicode（含中文），统一用 `src/git/refs.ts` 的 `isValidBranchName` / `branchNamePatternSource`，工具 schema 与运行时校验共用；不要在各处写死 ASCII 正则，否则中文分支会「工具放行、执行拒绝」。
- 轮末自动保存改动用的是占位提交信息；`git_commit` 与省略 SHA 的 `git_push` 另建带真实信息的正式提交：正式提交的父提交跳过占位存档链，随后被采纳为会话 ref 与工作区 HEAD，因此 Git 图谱与远端历史都不会出现占位信息。不能改写真实提交或已发布提交。
- 所有会话提交（自动保存、`git_commit` / `git_push`、逐文件撤销）都由 `GitManager` 统一构造：author 是会话拥有者（GitLab noreply 邮箱），正文末尾按运行时设置 `agent_commit_trailer` 追加署名 trailer（留空则不追加）；兜底作者由 `fallback_commit_author_name` / `fallback_commit_author_email` 配置；`run_command`（含容器内执行）禁止 `git commit` / `commit-tree` / `cherry-pick` / `rebase` / `am`，避免绕过署名与会话 ref 绑定。

## 测试

Vitest 限定 `test/**`，避免扫描 `data/` 下的第三方文件；单测放在 `test/unit/<module>.test.ts`，运维台脚本用 `ui-*.test.ts`。测试要 hermetic：无外网、不依赖开发机状态、清理临时目录、`afterEach` 停掉运行中的循环。行为变更要补测试，包含失败路径。

## 提交与 PR

使用 Conventional Commit（`feat:` / `fix:` / `docs:` / `chore:` 及 scoped 形式），标题中英文均可；一个逻辑改动一个提交，只 stage 相关文件，不要提交 `.env`、本地数据库或 `data/`。**每个提交都必须附带一份 `.changeset/*.md` 变更集文件**（见下节）。提交前跑 lint、typecheck、test。CI 跑 lint、typecheck、test、build 和 Docker smoke；推送 `main` 后由 `Release` 工作流处理发版，不要在功能分支打 tag。

## 版本与发布

包名 `@axetroy/corvex`，用 Changesets 管理版本与 npm 发布。

**每次提交都必须带一份变更集**：不允许有无变更集的提交。每个 commit 都在 `.changeset/` 下新增一份描述该次改动的 Markdown 文件，随代码一起 stage/commit。bump 类型按本次改动选：修 bug → `patch`，新增向后兼容能力 → `minor`，破坏性变更 → `major`。文件名必须唯一（用改动主题命名，小写连字符），不要复用或覆盖已有变更集文件。

**Agent 必须非交互式地写变更集**：不要运行 `pnpm changeset`（它会等待终端交互，在无 TTY 环境会卡住或报错）。直接用文件工具在 `.changeset/` 下创建一个描述性的 Markdown 文件，例如 `.changeset/subagent-ui.md`，内容格式固定为：

```md
---
"@axetroy/corvex": patch
---

一句话说明这笔改动对使用者的可见影响（中文或英文均可，与 CHANGELOG 风格一致）。
```

frontmatter 的包名必须精确为 `"@axetroy/corvex"`，版本值只能是 `patch` / `minor` / `major`；`---` 后空一行再写说明。文件名随意但需唯一、用小写连字符。写入后把该文件随相关改动一起 stage/commit。

**发布链路**：合并到 `main`（直接 push 或合并 PR 均可，工作流监听 `push`）后，`Release` 工作流检测到变更集会开/更新「Version Packages」PR（bump 版本 + 写 `CHANGELOG.md` + 删除变更集）；合并该 PR 触发 `changeset publish` 发布到 npm，工作流检测「npm 上已有该版本但远端没有对应 tag」后推送 `v*` tag，并在同一次运行中构建 GHCR 镜像与创建 GitHub release（GITHUB_TOKEN 推送的 tag 不会再次触发工作流，不能依赖 tag 触发）。发布走 npm 可信发布（OIDC），不使用 `NPM_TOKEN`：工作流需 `id-token: write` 且 CI 里 npm ≥ 11.5.1，并在 npmjs.com 为该包配置可信发布者（owner `axetroy`、repo `Corvex`、workflow 文件名 `release.yml`）；手动推送的 `v*` tag 仍会触发镜像与 release 流程。
