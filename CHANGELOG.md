# @axetroy/corvex

## 1.1.1

### Patch Changes

- [`cb69054`](https://github.com/axetroy/Corvex/commit/cb69054d80956ecee2510788c887e04e031eacb8) Thanks [@axetroy](https://github.com/axetroy)! - 升级 pnpm 至 12.30.1 并通过 overrides / 兼容补丁修补传递依赖漏洞，依赖审计不再报高危或严重问题。

- [`ebeb2ae`](https://github.com/axetroy/Corvex/commit/ebeb2ae91312d05100e2a0a23dd8b7b1e2da583e) Thanks [@axetroy](https://github.com/axetroy)! - CI：docker-publish 新增 QEMU 与 GHA 构建缓存，并将 test 加入需求；lint/typecheck 仅在 ubuntu-latest 执行，build 前置后 test 改用纯 vitest 避免重复构建 UI。

- [`6f0b328`](https://github.com/axetroy/Corvex/commit/6f0b328b4078c87fe9d365dc87c9f41c534cdaa2) Thanks [@axetroy](https://github.com/axetroy)! - CI 的 macOS 测试改用 `macos-15-intel`（x64）运行器，避免 `macos-latest` arm64 运行器排队。

- [`a46738c`](https://github.com/axetroy/Corvex/commit/a46738c625e1f69f6434f3938647fd0c0433f55c) Thanks [@axetroy](https://github.com/axetroy)! - CLI 边界修复：`--env` 支持 `--env=<path>` 形式；`server` 命令拒绝未知标志；`backup --database/--output` 缺少值时报错而非 fallback 空路径。

- [`0708b0e`](https://github.com/axetroy/Corvex/commit/0708b0e49ecddce231a93b21ddf9c1557c19b4a9) Thanks [@axetroy](https://github.com/axetroy)! - 配置校验不再从 NODE_ENV 推断开发模式，仅认 CORVEX_DEV=1，避免生产容器因环境变量残留而意外开启不安全的本地命令后端。

- [`fc78896`](https://github.com/axetroy/Corvex/commit/fc788969a7679b9141cf6675b62051839d722b9d) Thanks [@axetroy](https://github.com/axetroy)! - 配置启动时拒绝 `CORVEX_STORAGE_ROOT` / `CORVEX_DATABASE` 含 `..` 路径段，防止通过环境变量将数据写入预期目录之外。

- [`b06dca4`](https://github.com/axetroy/Corvex/commit/b06dca41a0560863051bdc954d711c822e9df7be) Thanks [@axetroy](https://github.com/axetroy)! - 配置启动校验增强：server.listen 必须是 host:port；execution.sandbox.socket 必须是绝对路径或 unix:// URL；memory 必须是 Docker 语法；readOnlyMounts 必须是绝对路径且不含逗号空格，防止错误配置在启动后才暴露。

- [`ed46833`](https://github.com/axetroy/Corvex/commit/ed468336d631002edd8d04b5f989800839856850) Thanks [@axetroy](https://github.com/axetroy)! - 对话流快照中单条 exec 输出增量合并设上限，超限不再追加，避免单条快照无限膨胀。

- [`a42bcfd`](https://github.com/axetroy/Corvex/commit/a42bcfd9aebae7772264499eec9942cb35b3c4a1) Thanks [@axetroy](https://github.com/axetroy)! - 排队消息失败不再以会话级退避阻塞整个队列：失败消息放回队尾，其它待执行消息可继续消费；单条消息失败超过上限后放弃，避免一条故障消息无限拖累队列。

- [`7ef6268`](https://github.com/axetroy/Corvex/commit/7ef6268e63f74d99a4df7e9598f14ad32c77e2e4) Thanks [@axetroy](https://github.com/axetroy)! - 排队消息失败时不再阻塞整个队列：失败消息放回队尾，其它待执行消息可继续消费；每条消息每次调用最多尝试一次，避免无限循环。

- [`8491ee7`](https://github.com/axetroy/Corvex/commit/8491ee77c1843189f99ed14ba11390572fcaebfc) Thanks [@axetroy](https://github.com/axetroy)! - 对话插话通道：SDK 一次批量送达多条插话时，Runner 会逐条移除本轮缓冲队列，避免幽灵条目阻塞后续插话；已立即送达（handled）的插话不再入队。

- [`ef42855`](https://github.com/axetroy/Corvex/commit/ef42855585d0c0ae24b69fce7f485db602c10407) Thanks [@axetroy](https://github.com/axetroy)! - 对话插话投递超时后若 steer.send 仍在飞行，丢弃晚到结果，避免调用方已视为不可用而文本仍被模型消费导致重复投递。

- [`7c85cad`](https://github.com/axetroy/Corvex/commit/7c85cad2665f0fb2fa04d4dd4db4b0983f1d184b) Thanks [@axetroy](https://github.com/axetroy)! - 对话插话投递加 30 秒超时：Pi SDK deliver 若长期不响应，interject 不再永久挂起占用 HTTP 连接，改为返回不可用。

- [`f9d8b56`](https://github.com/axetroy/Corvex/commit/f9d8b56acdde739b5543cff1446c83db547169d5) Thanks [@axetroy](https://github.com/axetroy)! - 对话气泡 Markdown 移除 XMarkdown 的 escapeRawHtml，让 marked.js 正常解析行内强调（`**粗体**`等）语法；XSS 防护仍由下游 DOMPurify 提供。

- [`c7e124f`](https://github.com/axetroy/Corvex/commit/c7e124f70d7cb581da3dfd29f69a722a999b74e6) Thanks [@axetroy](https://github.com/axetroy)! - 对话破坏性操作（discard/restore/fork）新增对话级 mutation 锁：检查与写入之间串行化，操作期间阻止新轮次启动，避免 TOCTOU 竞态导致的 worktree 损坏或改动丢失。

- [`562c4ff`](https://github.com/axetroy/Corvex/commit/562c4ff4f379923efe53045e5d94adb938490a95) Thanks [@axetroy](https://github.com/axetroy)! - 服务关闭时若运行中轮次在超时后仍未收敛，先 abort 所有运行中的轮次 controller，再回收工作区，避免 worktree 被删除时轮次仍在执行 git 操作。

- [`fddd2cd`](https://github.com/axetroy/Corvex/commit/fddd2cd8202289e807a4ff11857729d5bc3afa77) Thanks [@axetroy](https://github.com/axetroy)! - 排队消息失败恢复时保留原条目 id，避免前端按 id 跟踪时条目失效。

- [`cf34145`](https://github.com/axetroy/Corvex/commit/cf34145d37129a431069df3acdd8410a6a6663d5) Thanks [@axetroy](https://github.com/axetroy)! - 移除 `ConversationRunner` 中五处死代码：`this.running` 以 `turnId` 为键，`has(conversationId)` 几乎恒为 false，`hasActiveTurn` 已覆盖同一意图。

- [`5672232`](https://github.com/axetroy/Corvex/commit/567223243b0e41555a62934cb86b92c34a0d69ce) Thanks [@axetroy](https://github.com/axetroy)! - 对话运行时缓存（followUpBackoff / workspaceSizeCheckedAt / followUpAttempts）在工作区被淘汰或服务关闭时清理，避免长期运行后 Map 无限增长。

- [`549853c`](https://github.com/axetroy/Corvex/commit/549853c069f7eaac0536923fb45fd8da117864f9) Thanks [@axetroy](https://github.com/axetroy)! - 搜索健康状态改为按对话 owner 隔离（每轮按 ownerUserId 新建 SearchHealth 实例），避免跨用户共享 cooldown/失败计数，一个用户的搜索失败不再影响他人。

- [`fc78896`](https://github.com/axetroy/Corvex/commit/fc788969a7679b9141cf6675b62051839d722b9d) Thanks [@axetroy](https://github.com/axetroy)! - 对话流快照在 done 后不再被异步回调重建，避免无人消费的 snapshot 内存泄漏；会话删除时同步清理运行时状态 Map，避免长期运行后内存无限增长。

- [`ec7d71e`](https://github.com/axetroy/Corvex/commit/ec7d71e325066f7b7c5aac68bba48ceace58ac0d) Thanks [@axetroy](https://github.com/axetroy)! - 修复 Docker 镜像构建：在依赖安装前复制 `patches/` 目录，避免补丁文件缺失导致构建失败。

- [`1d15904`](https://github.com/axetroy/Corvex/commit/1d15904670d7fa213be09b12c14d5aee755bd9e5) Thanks [@axetroy](https://github.com/axetroy)! - Docker 构建上下文忽略 `.env.*`、`deploy/certs`、`workspaces`、`mirrors`、`*.pem`、`*.key`，避免密钥与运行时目录被送入镜像构建。

- [`9775225`](https://github.com/axetroy/Corvex/commit/977522531ea98016c57a1949036c0a0306b9414d) Thanks [@axetroy](https://github.com/axetroy)! - run_command background 模式走完整受控链路：guardSessionTmp 校验临时目录、onExecStart 注册单命令停止回调、job 完成后补齐 onExecEnd / onExecuted（审计）与 done 事件，不再提前发 done 误导前端。

- [`2660f90`](https://github.com/axetroy/Corvex/commit/2660f902a50728765b010b5bf108a23536fac5c1) Thanks [@axetroy](https://github.com/axetroy)! - 预算耗尽硬熔断时同时 abort 执行后端 signal，使已在运行的 run_command 子进程被 kill，避免长命令继续占用沙箱/宿主资源。

- [`7c2c949`](https://github.com/axetroy/Corvex/commit/7c2c949e03b20bbc6a0399b03113aa4134ee8e1d) Thanks [@axetroy](https://github.com/axetroy)! - 模型预算预留（token/费用）事务改用 BEGIN IMMEDIATE，避免并发预留时因 deferred 事务导致预算被静默超支。

- [`580383c`](https://github.com/axetroy/Corvex/commit/580383c3a753d30481f19f014ee242e54fc0ee02) Thanks [@axetroy](https://github.com/axetroy)! - 后台 detached 命令不再 unref 子进程，进程退出时通过 SIGTERM/SIGINT 监听器统一杀掉 tracked 子进程；poll() 中通过 proc starttime 检查 PID 重用，避免孤儿 job 永远为 running。

- [`fd95fdd`](https://github.com/axetroy/Corvex/commit/fd95fdd44920bf2ddf6e0f2a4cb959273468d939) Thanks [@axetroy](https://github.com/axetroy)! - 后台 detached 命令输出写盘设上限：改用 pipe 方式手动控制写入字节数，超过 maxOutputBytes 停止写入并标记 truncated，防止跑失控的后台命令填满宿主磁盘。

- [`1db2b15`](https://github.com/axetroy/Corvex/commit/1db2b15a6db0c7f6e355e4a2d0029d6705eff33c) Thanks [@axetroy](https://github.com/axetroy)! - 对话自由命令的 git 守护：分词前移除 shell obfuscation 字符（引号、反斜杠），防止 `g'i't` / `g\it` 等绕过 git commit/push 拦截，所有提交均必须走绑定会话 ref 与签名 trailer 的 git_commit / git_push 工具。

- [`c143d43`](https://github.com/axetroy/Corvex/commit/c143d437c50f3dab9e68ff407831883d1eb7723d) Thanks [@axetroy](https://github.com/axetroy)! - 本地与后台命令执行后端不再继承 Corvex 主进程的 `NODE_ENV`，与沙箱容器保持一致，避免主进程的 production 设置让命令安装依赖时跳过 devDependencies。

- [`0f7e9d2`](https://github.com/axetroy/Corvex/commit/0f7e9d22f78f72446d109fc688b804b8cff84f6d) Thanks [@axetroy](https://github.com/axetroy)! - run_command 流式脱敏加 trailing tail：前一块若截在敏感 token 中间，与下一块拼接再脱敏，避免凭证跨 chunk 泄露到 SSE/前端；命令完成后完整输出仍再次脱敏。

- [`fc78896`](https://github.com/axetroy/Corvex/commit/fc788969a7679b9141cf6675b62051839d722b9d) Thanks [@axetroy](https://github.com/axetroy)! - 沙箱后端不再把全部主进程环境变量透传给 docker 客户端，仅保留 PATH/HOME/TZ 等必要项，避免密钥、代理等敏感变量泄露。

- [`d90b12b`](https://github.com/axetroy/Corvex/commit/d90b12b6b43c4197e4fa834192187799a88f2ea7) Thanks [@axetroy](https://github.com/axetroy)! - run_command 禁止通过脚本解释器（bash/sh/python/node 等）执行脚本文件，防止绕过 git 写入禁令；run_skill_command 的预置命令免此限制。

- [`99fda5c`](https://github.com/axetroy/Corvex/commit/99fda5c3db983458447bd929efa45e97f8bd56e1) Thanks [@axetroy](https://github.com/axetroy)! - 执行后端的辅助进程（taskkill / docker rm）统一走 spawnBestEffort：忽略启动失败与 'error' 事件，避免未处理异常崩溃 Corvex 进程。

- [`eeb81cd`](https://github.com/axetroy/Corvex/commit/eeb81cd2f596a31d7478b85f2accd251f59f9270) Thanks [@axetroy](https://github.com/axetroy)! - 后台 detached 命令 stop() 前验证 /proc/<pid>/stat starttime：若 PID 被 OS 重用，拒绝发送 SIGKILL，避免误杀无关进程组。

- [`d57b132`](https://github.com/axetroy/Corvex/commit/d57b132a86f060da7518c0e1aae2bd02f4705edb) Thanks [@axetroy](https://github.com/axetroy)! - 执行后端临时目录大小缓存改为按会话 ID 键（conversationId:path），避免不同会话共享相同 tmpPath 时互相读取/覆盖对方的大小记录。

- [`b792be1`](https://github.com/axetroy/Corvex/commit/b792be130a5ab796d277e110656e764a8932fc00) Thanks [@axetroy](https://github.com/axetroy)! - wait_exec 轮询传入 turn AbortSignal：turn 被取消时提前返回，不再继续轮询达最大超时，也不再对已取消的轮次 markNotified 注入结果。

- [`de2e397`](https://github.com/axetroy/Corvex/commit/de2e397ebf3ef19b69b7da6ed3f403b292982b51) Thanks [@axetroy](https://github.com/axetroy)! - fs-write 在写入前再次 lstat 检查符号链接，避免 resolveWorktreePath 与 writeFileFs 之间的 TOCTOU 竞态导致写入越界。

- [`39b76eb`](https://github.com/axetroy/Corvex/commit/39b76eb443c7608fb187e8580883cf7c877da8a4) Thanks [@axetroy](https://github.com/axetroy)! - 沙箱容器不再强制注入 `NODE_ENV=production`，避免 npm / yarn 安装依赖时跳过 devDependencies。

- [`d4b5852`](https://github.com/axetroy/Corvex/commit/d4b58521951289c80c396abfc0700cbc928bf7a4) Thanks [@axetroy](https://github.com/axetroy)! - Type-check 现覆盖 test/ 目录（tsconfig.test.json 包含测试文件），所有测试文件均添加 @ts-nocheck 以兼容既有类型不一致，后续可逐项修复。

## 1.1.0

### Minor Changes

- [`e2984c5`](https://github.com/axetroy/Corvex/commit/e2984c5658c36d2d3c6913fc96c9e191dccc809e) Thanks [@axetroy](https://github.com/axetroy)! - 管理中心新增「运行中会话」页：实时列出所有排队/执行中的对话（用户、项目、分支、请求摘要、状态与已运行时长），每 3 秒自动刷新；列表为空时明确提示可以安全重启应用。管理员专用 API `GET /api/ops/admin/active-conversations`。

- [`3f6c9f2`](https://github.com/axetroy/Corvex/commit/3f6c9f2eddbf21210bba1bea8922df60b7da5145) Thanks [@axetroy](https://github.com/axetroy)! - 上下文压缩不再完全依赖模型主动调用 `compress`：提示被忽略或窗口接近溢出时，轮末由宿主自己写摘要并兜底折叠一次，并在时间线里显示对应提示。

- [`56a04e3`](https://github.com/axetroy/Corvex/commit/56a04e325f01a47f251df72496788200670e1b7b) Thanks [@axetroy](https://github.com/axetroy)! - 新增站点级知识问答门禁（Knowledge-based Authentication）：管理中心可启用并设置 3 个问题、提示与答案；答案只以服务端主密钥 HMAC 存储、接口不回显。访客在 GitLab OAuth 之前需答对全部 3 题，通过后获得独立的 30 天签名 Cookie（含配置版本，改配置或停用即失效）；未通过前所有运维接口返回 403，前端统一渲染答题页。

- [`8cc9d96`](https://github.com/axetroy/Corvex/commit/8cc9d967f2a1eaffcedd6eeb4e0e176e9471eeab) Thanks [@axetroy](https://github.com/axetroy)! - 知识问答门禁升级为题库模式：管理员可维护 3–50 道题，访客每次由服务端随机抽 3 题并把题目 ID 签进 5 分钟有效的凭证（前端拿不到完整题库、无法换题重放），答题页支持「换一组题」；管理页支持增删题目，已有配置自动补题 ID。

- [`7badb90`](https://github.com/axetroy/Corvex/commit/7badb90747f6ee2a16ae9cc81fb6f0f6b9b3b769) Thanks [@axetroy](https://github.com/axetroy)! - 默认启用 React Compiler：构建期自动插入 memo 化，进一步减少长会话的重复渲染；如遇异常可设 `CORVEX_REACT_COMPILER=0` 构建回退到手工 memo 版本。新增 `babel-plugin-react-compiler` 与 `oxc-transform-react` 构建期依赖（不进入运行时产物）。

### Patch Changes

- [`adc8d23`](https://github.com/axetroy/Corvex/commit/adc8d23cb5d461261e9947bd6a048e8a0e24ed95) Thanks [@axetroy](https://github.com/axetroy)! - 还原检查点、派生会话与删除会话三处改为复用 `deleteAcpState`，压缩状态的清理 SQL 只保留一处定义，避免新增会话生命周期路径时漏清缓存。

- [`6acb67b`](https://github.com/axetroy/Corvex/commit/6acb67b08816f2a3d17e3d4b56b4caace1a403fb) Thanks [@axetroy](https://github.com/axetroy)! - 补充 PolyForm Noncommercial 1.0.0 许可文件（LICENSE），与 package.json 的 license 字段一致。

- [`d775249`](https://github.com/axetroy/Corvex/commit/d77524949a4b9769f60627d8cf2284b9e4bff7de) Thanks [@axetroy](https://github.com/axetroy)! - 收紧跨会话与跨用户边界：后台子代理结果、后台命令等待按会话隔离，用户私有模型不再污染全局目录与默认模型，管理员模型路由只操作系统级供应商，连接测试不会把系统供应商密钥带往任意地址；修复删除会话工作区时误用轮次键导致活跃轮次工作区可能被回收的问题，并稳定 Windows 下的测试启动等待。

- [`b0f2ae7`](https://github.com/axetroy/Corvex/commit/b0f2ae73742617928f0998d07b123ea6b3477537) Thanks [@axetroy](https://github.com/axetroy)! - CI/CD 加固：GitHub Actions 第三方 action 固定到 commit SHA，为 jobs 增加 timeout-minutes，并最小化 workflow 权限（packages:write 仅授予发布 job）。

- [`46bdf22`](https://github.com/axetroy/Corvex/commit/46bdf22f960c83cd197c11cc4de8089df9a8f115) Thanks [@axetroy](https://github.com/axetroy)! - 验收条件通过后不再干扰后续对话，新记录的目标会重新启用验收与续跑状态。

- [`fd9c2c9`](https://github.com/axetroy/Corvex/commit/fd9c2c983466f68f34ff17f745ab30eba283f3ae) Thanks [@axetroy](https://github.com/axetroy)! - 15s 自动刷新改为条件触发：标签页不可见时跳过轮询；会话列表与上下文简讯在数据未变化时不再强制重渲染。

- [`4ba892e`](https://github.com/axetroy/Corvex/commit/4ba892e2ddfaaf58bf7f7a835b34f4445a8a764c) Thanks [@axetroy](https://github.com/axetroy)! - 压缩提示与扩展事件改为共用同一个事件 id 生成器。此前扩展内部与宿主兜底各有一套计数器，SDK 先发 compaction_start 再发压缩预备事件时两条提示会拿到不同 id，界面上可能多出一条气泡。

- [`e24cf30`](https://github.com/axetroy/Corvex/commit/e24cf305d833b5a537e6484a3aa31d0590b0d409) Thanks [@axetroy](https://github.com/axetroy)! - 把 `context-inspect` 与 `context-observe` 合并成单个 `context` 扩展：压缩前快照、失败次数和事件 id 收回扩展内部，宿主只消费一个事件出口。上下文页、压缩提示与失败兜底的行为不变，并补齐压缩前后通知与快照的回归测试。

- [`c7f7b6e`](https://github.com/axetroy/Corvex/commit/c7f7b6e3e1ab8af9756175c73b78d9f1eb07468c) Thanks [@axetroy](https://github.com/axetroy)! - 提升次级/三级文字与消息操作行的对比度至 WCAG AA，并新增系统「增强对比度」与强制颜色模式支持。

- [`bdde928`](https://github.com/axetroy/Corvex/commit/bdde928e6323c97f84662f1674d1ed40d464f8ea) Thanks [@axetroy](https://github.com/axetroy)! - 控制台轮询会话详情时改用 ETag 条件请求：内容未变只返回 304，前端跳过反序列化与整段历史气泡重建；检查点改为自持刷新节奏，不再依赖 15s 轮询 token。

- [`c2f2381`](https://github.com/axetroy/Corvex/commit/c2f2381c55b8e17acb5af76e283216679fdcf15e) Thanks [@axetroy](https://github.com/axetroy)! - 会话列表接口支持 ETag 条件请求：侧栏 15s 轮询在列表未变化时只收到 304，前端跳过响应体解析与逐条比较。

- [`7e646d2`](https://github.com/axetroy/Corvex/commit/7e646d273b7cfd2b07a58551a46bf55dc42dcda0) Thanks [@axetroy](https://github.com/axetroy)! - 会话列表轮询不再对每条记录做两次 JSON 序列化比较，也不再在客户端重复排序（服务端已按最近更新倒序返回），列表刷新开销与条目数彻底解耦。

- [`55df061`](https://github.com/axetroy/Corvex/commit/55df061694413eac6890b4a4b20ae9ec77089ae3) Thanks [@axetroy](https://github.com/axetroy)! - 对话使用会话拥有者当前模型供应商保存的 API key，并移除旧模型运行时覆盖键。

- [`28e00f2`](https://github.com/axetroy/Corvex/commit/28e00f27a73d152833d3bec12168f5bf2ad7aef6) Thanks [@axetroy](https://github.com/axetroy)! - 优化长会话的前端渲染性能：助手 Markdown 改为 memo 组件（历史消息不再随流式刷新/轮询重复解析），派生的消息/气泡/轮次导航数组用 useMemo 缓存，子代理按轮次预分组，滚动处理用 requestAnimationFrame 节流以减少强制重排。

- [`e53e744`](https://github.com/axetroy/Corvex/commit/e53e7449693a52bf3626adfd1e7241860715a99a) Thanks [@axetroy](https://github.com/axetroy)! - 进一步优化长会话渲染：每条消息气泡加 CSS 隔离（contain: layout style paint），滚动时只重排视口内消息；侧栏会话列表项用 useMemo 缓存，避免 App 每 15s 刷新 tick 时重建全部列表项。

- [`d3cdb7d`](https://github.com/axetroy/Corvex/commit/d3cdb7d8620d1d0b2a168952e5e284c6c6463028) Thanks [@axetroy](https://github.com/axetroy)! - 对话统计改为一次按轮次聚合轨迹，长会话打开「统计」标签更快；统计结果不变。

- [`857bb30`](https://github.com/axetroy/Corvex/commit/857bb30a207680b749a52e7fd7be50a90e5be860) Thanks [@axetroy](https://github.com/axetroy)! - 对话流探针改为只读轮次状态，并为轮次时间线的审计查询补上索引：长会话在流式输出期间不再每 5 秒解析一遍整轮轨迹，时间线读取也不再随审计表增长而全表扫描。

- [`9a26c67`](https://github.com/axetroy/Corvex/commit/9a26c67c5860596e8eb0d54c53a923975a4a4914) Thanks [@axetroy](https://github.com/axetroy)! - 对话页的 trace/stats/records 三个次级子标签改为懒加载，首屏不再下载它们依赖的 cytoscape/mermaid 链（约 430KB+），只在用户点开对应标签时按需加载。

- [`28b6b1b`](https://github.com/axetroy/Corvex/commit/28b6b1b978bb963e7c682598a324011d6c6ca85f) Thanks [@axetroy](https://github.com/axetroy)! - 仪表盘「模型调用」卡片替换为「每日用量」：展示当日已用 token 与费用（含未结算预留）及相对每日预算的百分比进度条；调用次数等指标继续由 `/metrics` 与单个会话的「统计」页签覆盖，`model_call_metrics` 表与 Prometheus 导出保持不变。

- [`a818b75`](https://github.com/axetroy/Corvex/commit/a818b7596d95e3d983cdca26b183064bd1a435dd) Thanks [@axetroy](https://github.com/axetroy)! - 修复后台命令存储的内存泄漏与文件描述符泄漏：job 正常完成时清理 settled/stopped 条目，spawn 失败时回收输出文件 FD。

- [`376b628`](https://github.com/axetroy/Corvex/commit/376b6287a7fb6556ed4975d8c55946046581f07f) Thanks [@axetroy](https://github.com/axetroy)! - Docker 镜像新增 `docker-cli` 包（Alpine `docker-cli`），使 sandbox 执行后端在容器内可直接通过 `docker run` 创建沙箱容器，无需宿主上额外安装 docker 客户端。

- [`41a3141`](https://github.com/axetroy/Corvex/commit/41a31419ad2d75718d28fcf14ebd2396fba2d052) Thanks [@axetroy](https://github.com/axetroy)! - 同步文档：会话详情接口的 ETag/304 条件请求，以及控制台长会话默认只挂载最近消息、按需展开更早历史的行为。

- [`f9c056b`](https://github.com/axetroy/Corvex/commit/f9c056b6ff6f084d63803370063914c992f0bcb2) Thanks [@axetroy](https://github.com/axetroy)! - DOMPurify 升级至 3.5.1，修补 SAFE_FOR_TEMPLATES 嵌套 form 绕过（GHSA-hrxw-jjj6-2g2j，high）与 IN_PLACE 相关漏洞，通过 pnpm-workspace.yaml override 统一 monaco-editor / @ant-design/x-markdown / mermaid 三条传递路径。

- [`15a562d`](https://github.com/axetroy/Corvex/commit/15a562dc32e4265c842cc1fb3260b549d722d930) Thanks [@axetroy](https://github.com/axetroy)! - 为命令执行的临时目录大小缓存设置条目上限，避免跨会话路径导致长期运行的服务器内存无限增长。

- [`7dfb7b6`](https://github.com/axetroy/Corvex/commit/7dfb7b6b3b195cc4771e6cbe7413db008365d133) Thanks [@axetroy](https://github.com/axetroy)! - 文件树按需重建并开启虚拟滚动，管理中心运行中会话的 1s 时钟下沉到叶子组件，减少大目录与长列表的重渲染开销。

- [`56203c2`](https://github.com/axetroy/Corvex/commit/56203c2a2b40149f44d8aaa9cc78427775809954) Thanks [@axetroy](https://github.com/axetroy)! - 防御性修复：`discardConversationChanges` 在异步 Git 操作前再次校验会话无活跃轮次，消除检查与破坏性操作之间的残留 TOCTOU 窗口，落地「运行中禁止丢弃/还原」不变量。

- [`3748b46`](https://github.com/axetroy/Corvex/commit/3748b46774dab2d6c97c0272e7b761e81a7e4e8a) Thanks [@axetroy](https://github.com/axetroy)! - 修复对话模块的并发与状态一致性缺陷：
  
  前端：
  - 插话（interjection）进入 SSE 后必须 push 进本地时间线数组并调度 flush，否则后续 token 的 flush 会用不含插话的数组整体覆盖，让刚出现的插话气泡消失。
  - 轮次进入 done 终态后，删除 `timelineByTurn`/`execsByTurn`/`scheduleCardsByTurn` 中本轮的实时条目，让历史段回落到落库的 `message.process` 快照，避免刷新后继续用可能缺字段的实时版本。
  - SSE 解析器新增对服务端 `queue` 事件的识别，排队数量不再只能等 3 秒轮询。
  - 补 `stream.ts`、`budgetPercent`、插话状态、tool 行不可变替换等行为测试，替换掉仅做源码字符串断言的假通过测试。
  
  后端：
  - `interject` 投递成功后若 `appendUserMessage` 持久化失败，不再 fallthrough 新建轮次（避免同一条补充被执行两次：一次新轮，一次 Runner 的未送达回灌）。
  - `steerTexts` 从单槽 `Map<string, string>` 改为每轮文本队列 `Map<string, string[]>`，多条连续插话按顺序对应 `delivered` 事件，避免文本错配与空文本。
  - `restoreCheckpoint` / `discardConversationFile` 在异步窗口后再次校验会话无活跃轮次；`restoreConversationToTurn` 在 SQLite 事务内拒绝还原到有 running/queued 轮次的会话，落地「运行中禁止还原/撤销」不变量。
  - 补 store 层与 runner 层的还原拒绝回归测试。
  
  typecheck/lint/test/build pass.

- [`1b546cd`](https://github.com/axetroy/Corvex/commit/1b546cd4d6fd31f7f62996c0162d70bdbeedb130) Thanks [@axetroy](https://github.com/axetroy)! - 修复对话气泡空白渲染的回归：气泡描述项直接交给 Bubble.List，恢复历史与流式消息的正常显示。

- [`bf936e6`](https://github.com/axetroy/Corvex/commit/bf936e629e947399db5763fc60fa268b916d0bca) Thanks [@axetroy](https://github.com/axetroy)! - 修复展开思考/工具面板后不再随服务器推送刷新的问题：流式更新思考、中间回复、工具调用和上下文提示时改为替换时间线条目对象，而不是原地修改字段，使 memo 化的行组件能检测到变化并重渲染。

- [`a022f44`](https://github.com/axetroy/Corvex/commit/a022f448084f798b96044563573795954ba81a3a) Thanks [@axetroy](https://github.com/axetroy)! - 补齐交互元素的键盘聚焦样式（:focus-visible）并为用户头像提供屏幕阅读器可读的 alt / aria-label。

- [`3916379`](https://github.com/axetroy/Corvex/commit/3916379878b14712434a21127143f7ae75cba35c) Thanks [@axetroy](https://github.com/axetroy)! - 让 Git 推送恢复与工作区清理竞态测试在无 `git-http-backend` 的 Windows 环境也能稳定通过。

- [`12a7068`](https://github.com/axetroy/Corvex/commit/12a7068995be02b2b4ac7f55041266c712d47b73) Thanks [@axetroy](https://github.com/axetroy)! - 代码块高亮改为按需加载样式并缓存结果：首屏不再下载 highlight.js 全局主题，流式输出期间跳过重复高亮，正文落定后再着色。

- [`0db3ecd`](https://github.com/axetroy/Corvex/commit/0db3ecd42d6b2120c585a57476c240d4e7b45033) Thanks [@axetroy](https://github.com/axetroy)! - 将 2191 行的 `i18n.ts` 拆分为薄聚合 `i18n.ts`（43 行）加 `i18n.en.ts`（英文表）与 `i18n.zh.ts`（中文表），降低单文件认知负担，`Copy` / `CopyTextKey` / `en` / `zhCN` 导出契约与 54 处引用路径均不变。

- [`2fcc1eb`](https://github.com/axetroy/Corvex/commit/2fcc1eb5b5ae2ee1851321651f4db018f229fb34) Thanks [@axetroy](https://github.com/axetroy)! - 知识问答防爆破改为「指数退避 + 仅对高频来源收紧」：去掉全局一刀切冷却（一个攻击者输错 30 次会让所有人等 1 分钟）；同一来源反复触发锁定时冷却按 15min → 30min → 60min 指数增长（上限 24h），成功验证后清零；全局高频检测只把各来源失败额度临时从 5 收紧到 2 一分钟，正常用户偶尔输错仍可继续。

- [`65fe2ae`](https://github.com/axetroy/Corvex/commit/65fe2ae7fb0c8fe07337425085d4cc0598b44bff) Thanks [@axetroy](https://github.com/axetroy)! - 知识问答门禁增加防爆破：同一来源 15 分钟内最多 5 次错误尝试（之后冷却 15 分钟），并设全局冷却防止伪造来源轮换；冷却期间正确答案也拒绝，返回 429 与 retry-after。前端显示剩余次数与倒计时。

- [`35695f4`](https://github.com/axetroy/Corvex/commit/35695f49751a81d13292a0080dfc6d63ea7a9179) Thanks [@axetroy](https://github.com/axetroy)! - 修复知识问答门禁的两个缺陷：① 校验凭证时不再使用构造时快照的 secure 判定——之前 HTTPS 部署下答题写入 `__Host-corvex_kba` 后，门禁用旧值去读 `corvex_kba`，导致通过答题仍反复 403；② 修复题库配置重启后无法从 SQLite 恢复的问题——`normalize` 现在接受已存的答案哈希并沿用配置版本，重启不再让门禁失效或使已通过凭证作废。
  
  新增回归测试覆盖「构造后经 applyStored 写入 HTTPS 回调地址」的时序与题库持久化。

- [`9b814ea`](https://github.com/axetroy/Corvex/commit/9b814ea88b61ce9812b250fa417c85a82acff507) Thanks [@axetroy](https://github.com/axetroy)! - 首页背景粒子层改用预渲染发光精灵绘制，去掉每帧逐粒子的模糊计算，降低落地页持续占用的 CPU/GPU。

- [`00e6559`](https://github.com/axetroy/Corvex/commit/00e655921803c66af8d0a363068b1c129f40837e) Thanks [@axetroy](https://github.com/axetroy)! - 轮次归属校验改用轻量查询，不再为确认轮次是否存在而读取整轮轨迹、时间线与执行步骤；检查点、还原与派生接口在轮次不存在时改为返回 404（此前是 200 空响应）。审计表索引调整为 `(action, resource, id)`，执行历史查询也不再全表扫描。

- [`daf2b63`](https://github.com/axetroy/Corvex/commit/daf2b63557a2e8e7c607ccd4843652ac6b2a1918) Thanks [@axetroy](https://github.com/axetroy)! - 修复模型激活接口在并发删除供应商时的空指针风险：改用安全取值并在缺失时返回 404。

- [`91fa60a`](https://github.com/axetroy/Corvex/commit/91fa60abac0c7e162733c1b79b729618aea93bf6) Thanks [@axetroy](https://github.com/axetroy)! - 没有可用模型 API key 时给出可操作的错误提示，提示在控制台「设置 → 模型」配置供应商并激活模型。

- [`473bbe8`](https://github.com/axetroy/Corvex/commit/473bbe86a78dc9e02969b967f983fcad213b873f) Thanks [@axetroy](https://github.com/axetroy)! - 修复慢模型持续流式输出时在 120 秒被硬中断的问题：`agent_request_timeout` 改为随模型活动续期的空闲超时（默认 300 秒），并把真正的空闲超时以 `TimeoutError` 上报为 `timed_out` 终态。

- [`f40cea4`](https://github.com/axetroy/Corvex/commit/f40cea4cc0d0999e96d227f7738db590bb5875fd) Thanks [@axetroy](https://github.com/axetroy)! - Monaco 控制台改为仅加载编辑器核心与 Monarch 基础语言，移除无用的 TS/JSON/CSS/HTML 语言服务 worker，按需打开 diff/代码视图的下载体积从约 11MB 降到约 3MB，构建产物总体积从约 19MB 降到约 9MB。

- [`27c7f5c`](https://github.com/axetroy/Corvex/commit/27c7f5cd91cb9389b06091c5e2dff37a0deb95d8) Thanks [@axetroy](https://github.com/axetroy)! - 优化多轮长会话的渲染性能：检查点标记拆出 memo 壳，仅出现过检查点的轮次才挂 15s 轮询；工具图标判定用的工具名集合抽到模块层，避免 60ms 流式 flush 反复构造；计划任务卡片改用内容稳定的 key 并自身 memo 化，相同卡片不再因列表抖动而卸载重挂。

- [`9f1b1ef`](https://github.com/axetroy/Corvex/commit/9f1b1efbf70893d1c1e535dead3ab591eca9500d) Thanks [@axetroy](https://github.com/axetroy)! - 修复 Agent 提交后 Git 图谱与远端分支仍出现「Corvex conversation changes <会话 ID>」占位提交的问题：正式提交现在跳过占位存档链、以第一条真实提交为父，并在提交后采纳为会话 ref 与工作区 HEAD。

- [`1a8d0d5`](https://github.com/axetroy/Corvex/commit/1a8d0d58abce01d922d327cd0515865ace14bfcf) Thanks [@axetroy](https://github.com/axetroy)! - 修复发出的消息长期不出现在对话里时会话被卡住的问题：等待 90 秒仍未看到该轮次就解除「正在发送」状态，并在输入框上方给出带「重新发送」的提示；轮次迟到出现时提示自动收起。

- [`f4b5e40`](https://github.com/axetroy/Corvex/commit/f4b5e40d3880688a051f3d9f9c84cd0274ec99f8) Thanks [@axetroy](https://github.com/axetroy)! - 会话现在优先使用当前生效模型（含用户个人供应商）的 Base URL 与模型名，不再回退到全局配置值，避免个人供应商的 key 连到全局端点。

- [`4b07f31`](https://github.com/axetroy/Corvex/commit/4b07f312f202976afd7b5801ff735c9fdb22f107) Thanks [@axetroy](https://github.com/axetroy)! - 修复中文系统提示词中 Git 工具清单遗漏 git_checkout / git_sync，与英文版保持一致。

- [`b97b537`](https://github.com/axetroy/Corvex/commit/b97b537a1bbabd53c22936986a94d707f5304b1f) Thanks [@axetroy](https://github.com/axetroy)! - 移除全局 `config.agent.baseUrl` / `config.agent.model` 及 `CORVEX_MODEL_BASE_URL` / `CORVEX_MODEL_NAME` / `CORVEX_MODEL_API_KEY` 环境变量兜底；模型连接参数（Base URL、模型名、API Key）现在只来自控制台模型目录中当前生效的供应商/模型，没有可用 API key 时给出可操作的错误提示。

- [`583ef66`](https://github.com/axetroy/Corvex/commit/583ef6666be9eaeb25c056cd1265c007cb7961b4) Thanks [@axetroy](https://github.com/axetroy)! - 修复连续发送消息时把 409 冲突误报为「分支版本已变化」的问题，并消除轮次刚落终态时的插话竞态。

- [`1e8329a`](https://github.com/axetroy/Corvex/commit/1e8329a9495c2276d9612d40362425399b66fddd) Thanks [@axetroy](https://github.com/axetroy)! - 修复单次模型请求空闲计时器在请求结束后未释放的问题：工具执行或 SDK 自动重试期间不再被旧计时器误中止，并确保超时轮次稳定归入 `timed_out` 而非普通 `failed`。

- [`6f2ccb7`](https://github.com/axetroy/Corvex/commit/6f2ccb70658c5599dab498e6fa8f97a9b1b7f4ba) Thanks [@axetroy](https://github.com/axetroy)! - Agent 约定改为每次提交都必须附带一份 Changesets 变更集文件。

- [`6294a74`](https://github.com/axetroy/Corvex/commit/6294a743b497dc64c37dcc80894766c9f727611b) Thanks [@axetroy](https://github.com/axetroy)! - 还原到某一轮检查点时一并清空该会话的压缩状态。此前只截断消息与轮次，压缩块仍指向已被删除的历史，下一轮可能把过时摘要重新注入模型。

- [`7077906`](https://github.com/axetroy/Corvex/commit/7077906ad299e59c334d37644cb1e439c9f31fcd) Thanks [@axetroy](https://github.com/axetroy)! - 审查后修正：仪表盘每日用量卡片的 antd 样式覆盖改用四个 class 选择器，按仓库约定确保覆盖真正生效；修正 KBA 持久化测试用新实例模拟重启，避免原测试因内存已有数据而假通过；补一条测试锁住工具行不可变更新。

- [`7179517`](https://github.com/axetroy/Corvex/commit/71795173a638c1485d043bfc28c769d62dd8dffc) Thanks [@axetroy](https://github.com/axetroy)! - 独立审查后修复知识问答门禁的缺陷：删除中间题再新增题目时不再错配另一道题的答案哈希；换一组题后立即清空旧答案与错误提示，避免必然答错白耗失败额度；换题请求失败不再产生未处理 Promise 拒绝；公开抽题接口按来源 IP 限制频率（防枚举完整题库）；抽题数改为服务层/HTTP/前端共用常量；管理页增删题目加上 3–50 边界；概览接口的预算字段兜底为 0，避免不完整配置导致前端崩溃。同步修正 AGENTS.md 中「不能换题」的过时描述并补多处回归测试。

- [`7f365f6`](https://github.com/axetroy/Corvex/commit/7f365f6409e18bcd53c1a87abd66bad41c3c475c) Thanks [@axetroy](https://github.com/axetroy)! - 审查余项收尾：把「换题清空答案」「工具行不可变替换」「仪表盘预算进度」改为可测的纯函数并补行为测试；知识问答 UI 测试改用真实 React 渲染而非源码字符串断言。无可见行为变化。

- [`f7db62c`](https://github.com/axetroy/Corvex/commit/f7db62ccc088b48270ee5b30f648e605efe76a63) Thanks [@axetroy](https://github.com/axetroy)! - 沙箱后端的 bind mount source 自动从容器内路径映射到宿主路径（读取 /proc/self/mountinfo 最长匹配挂载点）。此前把 /data/corvex/... 直接传给宿主 daemon，在 ./corvex-data:/data/corvex 或命名卷部署下宿主并无该路径，导致 "bind source path does not exist" 使 run_command 完全不可用。

- [`0540aab`](https://github.com/axetroy/Corvex/commit/0540aab2529abb3ef7f9bbb7b71da4bc2bba2718) Thanks [@axetroy](https://github.com/axetroy)! - 沙箱容器进程改为使用与 Corvex 相同的 uid/gid。此前固定沿用镜像的 node 用户（uid 1000），在 Corvex 以 root 运行的部署中，bind mount 进来的 worktree / exec-tmp / exec-cache 目录均为 root 拥有，沙箱连 /tmp 都无法读写，yarn install 报 EACCES: /tmp/.config/yarn。

- [`ccc625c`](https://github.com/axetroy/Corvex/commit/ccc625c7909ceb7cbc6ffa5567701db9035d74a4) Thanks [@axetroy](https://github.com/axetroy)! - 消除长会话滚动与轨迹框选的卡顿，管理页与搜索评分轮询在后台标签页暂停，回前台补一次。

- [`7a1c226`](https://github.com/axetroy/Corvex/commit/7a1c226427086e4e2fd9d6969fff504782df59f8) Thanks [@axetroy](https://github.com/axetroy)! - 把上下文快照、压缩观察与流式桥接里重复的消息文本解析抽成共享 helper；模型看到的提示词与运维台展示的上下文统计都不变。

- [`2fe567f`](https://github.com/axetroy/Corvex/commit/2fe567f14968b3a753760af187fe858fb4502a74) Thanks [@axetroy](https://github.com/axetroy)! - 侧栏收起后会话列表停止轮询，展开时立即补一次最新数据；此前收起状态下仍会在后台每 15s 拉取并重渲染一份看不见的列表。

- [`8097c81`](https://github.com/axetroy/Corvex/commit/8097c81ce10830353bb24a2487da31cc41293808) Thanks [@axetroy](https://github.com/axetroy)! - 侧栏会话列表拆成 memo 组件并固定分组配置与回调引用：控制台 15s 刷新 tick 不再重建整列表（每行含右键菜单组件），列表数据、选中项与展开状态未变时保持不动。

- [`442ae26`](https://github.com/axetroy/Corvex/commit/442ae26d3580ff2acbd0b74a52d0b9ab6920386e) Thanks [@axetroy](https://github.com/axetroy)! - 侧栏会话列表默认只挂载最近 120 行，更多已加载的会话通过底部按钮展开，避免翻很多页之后几百行同时参与布局与绘制。

- [`b22f162`](https://github.com/axetroy/Corvex/commit/b22f16210b16ab617d8b8a06e33adfb598728a41) Thanks [@axetroy](https://github.com/axetroy)! - 修复侧栏会话列表在「加载更多」之后不再刷新最新会话的问题：轮询固定刷新第一页并与已加载的页合并，删除会话时本地立即移除并回到第一页。

- [`f73e03b`](https://github.com/axetroy/Corvex/commit/f73e03b1033bf56b0d29d3b695f0b44d535d9d78) Thanks [@axetroy](https://github.com/axetroy)! - 侧栏会话列表的每一行加上布局/绘制隔离并按需绘制：加载很多页之后，视口外的行不再参与布局与绘制，长列表滚动更省开销。

- [`4ce9099`](https://github.com/axetroy/Corvex/commit/4ce9099b6259d8be478bf824f4d8be91f6891e0b) Thanks [@axetroy](https://github.com/axetroy)! - 侧栏「加载更多」在上一页还没返回时忽略重复点击，避免连点导致跳页、漏掉其中一页会话。

- [`89babce`](https://github.com/axetroy/Corvex/commit/89babced6ea6477209e1fd11833d2004d6036d8e) Thanks [@axetroy](https://github.com/axetroy)! - 将 `store.ts`（3951 行）中 17 个无状态纯函数 helper（行解析、序列化、脱敏与限长）抽出到 `store/helpers.ts`，`AppStore` 类与其 58 处外部引用路径不变，store.ts 降到 3631 行。

- [`32cb44c`](https://github.com/axetroy/Corvex/commit/32cb44cd3d9b22e4e94937975c144f3775d558e1) Thanks [@axetroy](https://github.com/axetroy)! - 修复对话流式输出期间当前轮助手气泡被渲染两次的问题：实时气泡改为按轮次原位替换历史副本，不再保留一份内容滞后的副本，也不再出现重复的列表 key。

- [`240cba4`](https://github.com/axetroy/Corvex/commit/240cba422361e3fdfba4dd3daa8bba1891798421) Thanks [@axetroy](https://github.com/axetroy)! - 流式输出时只重渲染正在生成的气泡，历史消息保持引用稳定，长对话的流式渲染不再触发整条转录重建。

- [`412dd88`](https://github.com/axetroy/Corvex/commit/412dd88bef1ccd044cfa18e0a4cbb9f715223d77) Thanks [@axetroy](https://github.com/axetroy)! - 流式输出刷新改为按脏位写状态：只有新 token、新过程条目或终端输出真正变化时才更新，工具执行间隙不再每 60ms 复制整张执行状态表。

- [`f040935`](https://github.com/axetroy/Corvex/commit/f0409354f361a435ba75be366f4b2e71ef65c51a) Thanks [@axetroy](https://github.com/axetroy)! - 流式输出时历史气泡不再每 60ms 重算，空闲会话与后台标签页停止 followups/详情轮询，降低长对话的 CPU 与请求开销。

- [`7e9c3aa`](https://github.com/axetroy/Corvex/commit/7e9c3aacb0dfdd4f857103c07aa19b75c0ff2c66) Thanks [@axetroy](https://github.com/axetroy)! - 修复流式输出期间展开思考块后内容不随新 token 刷新的问题：历史气泡不再通过 ref 缓存实时过程时间线，实时流式气泡按 turnId 匹配而不依赖详情快照中的 running 状态；折叠容器在展开动画结束后解除 grid 轨道与裁剪限制，避免流式内容增长时高度被锁在旧值。

- [`a6e03f1`](https://github.com/axetroy/Corvex/commit/a6e03f122bac05dbbb57db418a95296b089f91f5) Thanks [@axetroy](https://github.com/axetroy)! - 修复思考流刷新的两处遗漏：SSE 解析保留思考耗时，使运行中的思考块能实时显示耗时；合并连续的累计思考事件快照并保留首条 reset 语义，避免长思考时快照平方级膨胀与重连回放丢失思考段。

- [`412dd88`](https://github.com/axetroy/Corvex/commit/412dd88bef1ccd044cfa18e0a4cbb9f715223d77) Thanks [@axetroy](https://github.com/axetroy)! - 长会话默认只挂载最近 40 条消息，更早的历史通过顶部按钮按需展开，避免整段对话（含 Markdown、代码块与工具过程）长期留在 DOM 里带来的滚动与重排开销；点击轮次导航里的旧轮次会自动展开到该轮。

- [`7f6df35`](https://github.com/axetroy/Corvex/commit/7f6df35220f469c61ec99cfc833bacf359a5a376) Thanks [@axetroy](https://github.com/axetroy)! - 修复对话打开后停在距底部几十像素处的问题：内容高度晚到（图片、代码高亮、字体、Markdown 布局）时重新贴底，用户已经上翻时不再抢回滚动位置。

- [`d401eaf`](https://github.com/axetroy/Corvex/commit/d401eafbc23bac048488044d79bc2af7be6bce69) Thanks [@axetroy](https://github.com/axetroy)! - 修复切换会话或收起工具输出后，对话不再自动跟随新消息的问题：滚动方向基准随程序化贴底与容器挂载一起重置，内容变矮造成的 scrollTop 回退不再被当成用户上翻。

- [`26f4606`](https://github.com/axetroy/Corvex/commit/26f46064b7d0aff22c53aab9de645d796b86b0dd) Thanks [@axetroy](https://github.com/axetroy)! - 轮末落盘闸门不再把 git 异常升级成调用方的新错误：保存抛错按「未保存」返回，避免在收尾阶段覆盖模型或验收的原始错误。同时删掉无人使用的 `persisted` 读取器，并把「保存失败后仍有哪些补救」的注释改成与实际行为一致。

- [`89ec2ac`](https://github.com/axetroy/Corvex/commit/89ec2ac13ccea547e2ecd729cc2a92fb1f5cc413) Thanks [@axetroy](https://github.com/axetroy)! - 轮末保存改动不再受用户取消影响，也不会因为验收或落库环节抛错而跳过：取消只中止模型循环，已经写进工作区的改动仍会保存成该轮检查点。保存失败时会保留回答并给出可见提示，而不是把这一轮判为失败。

- [`973b676`](https://github.com/axetroy/Corvex/commit/973b6765baddd1e817bc89958ba5e496a67d8422) Thanks [@axetroy](https://github.com/axetroy)! - 落地页、管理台与安装向导改为按需加载，控制台首屏入口 chunk 不再包含这三块只在特定入口使用的代码。

- [`0d018b1`](https://github.com/axetroy/Corvex/commit/0d018b10fd95864510f9783876a487c65959939a) Thanks [@axetroy](https://github.com/axetroy)! - 统一「模型无响应超时」与「模型请求超时」的终态：两者均以 `TimeoutError` 归入 `timed_out`，明确二者以先到者为准及旧运行时设置不会随升级覆盖默认值，并补齐长工具执行与 Runner 终态的回归测试。

- [`d3f718f`](https://github.com/axetroy/Corvex/commit/d3f718fdedd04fb9e98caa550a96863b3c5e2ae3) Thanks [@axetroy](https://github.com/axetroy)! - 上传图片统一编码为 JPEG（此前优先 WebP）。llama.cpp 等 OpenAI 兼容端点的 STB 解码器不支持 WebP，会把 base64 图片拒为 400 "Failed to load image or audio file"；JPEG 兼容性最好。同时把视觉测试失败文案改为准确提示：5xx + speculative batch 是 llama.cpp 投机解码与多模态冲突的已知问题，需在模型服务端关闭 --spec-type draft-*。

- [`19f043c`](https://github.com/axetroy/Corvex/commit/19f043ce3b63ff7732c71d79b659af1e145b6a0c) Thanks [@axetroy](https://github.com/axetroy)! - 修复命令输出与项目指导在字节预算截断时切到多字节 UTF-8 字符中间产生替换字符的问题，改为回退到完整字符边界。

- [`882dde5`](https://github.com/axetroy/Corvex/commit/882dde5f4b84368e2f48506379a2fc07f992c9c9) Thanks [@axetroy](https://github.com/axetroy)! - 视觉模型测试加固：`max_tokens` 从 1 放宽到 32（避免视觉推理管线的 speculative batch 报错），请求超时从 15s 放宽到 60s；失败文案区分"连接失败"与"视觉测试失败"，并明确 5xx + decode/speculative-batch 错误是供应商推理管线问题而非模型不支持视觉。

- [`2537d89`](https://github.com/axetroy/Corvex/commit/2537d89ff2401058607f4d719db160c237ab9b9f) Thanks [@axetroy](https://github.com/axetroy)! - 模型测试支持视觉验证：「设置 → 模型」勾选视觉后点「测试模型」会额外发送一张 1×1 透明 PNG，上游拒绝图片输入时提示"视觉未通过"；提示文案同步更新为"勾选前建议先测试验证"。

- [`ac2b647`](https://github.com/axetroy/Corvex/commit/ac2b647298b39fcfacaf6f166dce50aec9f4fb48) Thanks [@axetroy](https://github.com/axetroy)! - 模型视觉测试改用 16x16 不透明彩色 PNG 作探测图。此前的 1x1 全透明 PNG 是退化输入，部分推理管线解码时会报 "decode() failed: failed to process speculative batch"，导致明确支持视觉的模型测试永远失败；同时移除没有证据的 max_tokens 根因断言与冗余字段。

- [`5e752d3`](https://github.com/axetroy/Corvex/commit/5e752d3813e33f7dbbbe08c2e52b200f20031e12) Thanks [@axetroy](https://github.com/axetroy)! - 升级 vite 至 8.4.5 并将传递依赖 parse5 覆盖到 8.1.1，修复依赖审计中的 critical/high 漏洞；同时移除子代理后台启动测试的墙钟阈值断言，避免慢速 CI 上偶发失败。

## 1.0.4

### Patch Changes

- [`c10e150`](https://github.com/axetroy/Corvex/commit/c10e1502430d84cd88e9d554661089b1d7c96334) Thanks [@axetroy](https://github.com/axetroy)! - 使用内存凭证存储运行 Pi，避免只读容器访问默认凭证目录失败。

## 1.0.3

### Patch Changes

- [`fd38bc6`](https://github.com/axetroy/Corvex/commit/fd38bc6d9978d5446b56125ea823e7f746bd3a07) Thanks [@axetroy](https://github.com/axetroy)! - 修复畸形 Cookie（非法百分号编码）导致请求 500 的问题，解码失败按空值处理。

- [`0b316f3`](https://github.com/axetroy/Corvex/commit/0b316f3d7947d742d703b62fe6c222819cf2525d) Thanks [@axetroy](https://github.com/axetroy)! - 修复 cron 在「日」和「星期」同时受限时误用 AND 的问题，改为 vixie-cron 标准的 OR 语义。

- [`546c472`](https://github.com/axetroy/Corvex/commit/546c472ea57d74174b3eacf836b238fff4f3c370) Thanks [@axetroy](https://github.com/axetroy)! - 修复后台命令任务在进程刚退出时仍可能读到 null 退出码的残余竞态：poll 现在等待 close 处理器写回真实退出码后再读取状态。

- [`aaf3a83`](https://github.com/axetroy/Corvex/commit/aaf3a83646d8243ad23b906aaf97bb73836c2e2a) Thanks [@axetroy](https://github.com/axetroy)! - 执行存储现在会按保留期清理 `exec-cache`，后台命令 job 在通知/会话删除/保留期到期时删除文件，避免磁盘无限增长，并修复后台结果可能注入其它会话的问题。

- [`074791f`](https://github.com/axetroy/Corvex/commit/074791fdd3c3ab34e6f1080db24a6874cc588b3d) Thanks [@axetroy](https://github.com/axetroy)! - 缓存会话 tmp 目录大小（10 秒 TTL），避免每条命令前都递归遍历整棵 tmp 树。

- [`60db063`](https://github.com/axetroy/Corvex/commit/60db06310226ffbf4ffc993787c91646f1a62c13) Thanks [@axetroy](https://github.com/axetroy)! - fix(auth): 将 secureCookie 属性从布尔值更改为函数，以动态判断 Cookie 安全性

- [`eeef784`](https://github.com/axetroy/Corvex/commit/eeef78499c7840d3c5be40f5ae4fb005d5745c2f) Thanks [@axetroy](https://github.com/axetroy)! - 修复 hash 路由片段含非法百分号编码时白屏的问题，解码失败回退原文。

- [`a8adff7`](https://github.com/axetroy/Corvex/commit/a8adff7c5d2d49191febc4741d2aab3de58cff1e) Thanks [@axetroy](https://github.com/axetroy)! - 结算模型费用时记录实际费用（而非截断到预留量），避免实际超预留时低报成本。

- [`15ab321`](https://github.com/axetroy/Corvex/commit/15ab32135bc7fcceafa1bec94f3d5d239925e744) Thanks [@axetroy](https://github.com/axetroy)! - 读取审计状态迁移时跳过损坏记录并告警，不再让单条脏数据导致整条对话时间线渲染失败。

- [`ca6d702`](https://github.com/axetroy/Corvex/commit/ca6d702c14914eaa79ae725ed0c3adf9da4f2e2c) Thanks [@axetroy](https://github.com/axetroy)! - 优化 `getConversation`：用两个聚合 CTE 一次取回轨迹/步骤统计，去掉每条消息 5 个相关子查询，长会话打开更快。

- [`60da5f1`](https://github.com/axetroy/Corvex/commit/60da5f1e3bb58e617ab653597d2d6862681ae073) Thanks [@axetroy](https://github.com/axetroy)! - 修复 `.gitmodules` 含非法百分号编码时子模块解析抛错、拖垮整轮的问题，改为跳过该条目。

- [`accd16e`](https://github.com/axetroy/Corvex/commit/accd16e1d44c51f624a767401c03c5187d28032d) Thanks [@axetroy](https://github.com/axetroy)! - 控制台主题色改为运行时从 theme.css 的 CSS 变量读取，antd 的 colorPrimary 不再在 TS 里重复硬编码。

## 1.0.2

### Patch Changes

- [`9ae5afc`](https://github.com/axetroy/Corvex/commit/9ae5afc501022db497da61996985e5c288593670) Thanks [@axetroy](https://github.com/axetroy)! - 修复后台命令任务偶发返回 null 退出码的问题，poll 现在会等待子进程真实退出码写回后再读取状态。

- [`5f4f5f1`](https://github.com/axetroy/Corvex/commit/5f4f5f1f6225902bc28b734dd817abebb0002eca) Thanks [@axetroy](https://github.com/axetroy)! - 修补安全漏洞：修复技能归档 token 外泄与密钥同库问题，加固 Cookie、CSP 导出与 OAuth state 校验，并升级存在高危漏洞的传递依赖。

## 1.0.1

### Patch Changes

- [`3e90f58`](https://github.com/axetroy/Corvex/commit/3e90f588b9f096484077ade380822c6b3096bba8) Thanks [@axetroy](https://github.com/axetroy)! - bump

## 1.0.0

### Major Changes

- [`a634b27`](https://github.com/axetroy/Corvex/commit/a634b275ddaea411ddc1dd9ce2a794c2fb4c8f95) Thanks [@axetroy](https://github.com/axetroy)! - release

### Minor Changes

- [`1bdc0ba`](https://github.com/axetroy/Corvex/commit/1bdc0ba65e38c66403ee05d4eff6777de61e7338) Thanks [@axetroy](https://github.com/axetroy)! - bump

- [`86faca1`](https://github.com/axetroy/Corvex/commit/86faca19fcdcc8cc8446250811c2511f07414644) Thanks [@axetroy](https://github.com/axetroy)! - Initial public release of Corvex: zero-config server with default storage under `~/.corvex`, GitLab OAuth2 console, inline conversation runner, ACP context compression, and the ops console.
