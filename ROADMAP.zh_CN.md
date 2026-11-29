# 路线图

本文档只记录尚未实现或延期的特性与后续实施方案。已实现的内容不在本文重复记录，其设计契约见对应的 `*-design.md` 文档。本文档只保留中文版本。

## 后续方案：支持小时级长任务（待实施）

### 目标

把「短对话生命周期」升级为「长任务生命周期」：进度写成可恢复的状态机，无进展变成硬停止条件，验证交给干净上下文。下面列出仍未完成的部分。

### P1-1 超窗重试保留摘要与工具证据

- **问题**：超窗重建会话时只保留运行中的插话，连滚动摘要都丢弃，且只重试一次（`src/agent/pi.ts:575-620`），长任务在上下文最紧张的时刻反而失忆。
- **方案**：重试时重新注入 `turn.summary`、`buildToolEvidence` 与最近若干轮文本；窗口收缩改为可配置的多级回退，重试次数可配。
- **验收**：构造超长轨迹触发溢出后，模型仍能引用摘要中的既有结论与工具证据。

### P1-2 完成条件与独立验证

- **问题**：没有目标 / 验收契约；现有 `claim-verification` 只校验「工具是否调用过」，不校验「结果是否满足目标」，模型容易自评完成。
- **方案**：任务开始时把可测试的完成条件写入会话 ref 中的契约文件；轮末由全新上下文的 validator 按黑盒断言验证；验证不通过不得宣称完成，而是生成修复步骤再验证。
- **涉及文件**：`src/agent/prompts/conversation.ts`、`src/app/conversation-runner.ts`、`src/git/manager.ts`。
- **验收**：目标未满足时，即便模型声称已完成，轮次也不标记为成功。

### P1-3 `run_command` 超时转后台

- **问题**：`executeBoundedCommand` 同步等待，超时直接 kill 整个进程组（`src/agent/execution/tool.ts`、`execution-design.md:145`）；一个 10 分钟构建会阻塞整轮，让长命令更容易撞上会话超时。
- **方案**：新增 detached 执行：`run_command` 可返回 jobId 立即继续，`wait_exec` / SSE `exec` 事件回填结果；超时转后台而非 kill；新增任务表与跨重启恢复。
- **涉及文件**：`src/agent/execution/tool.ts`、`src/store.ts`、`src/model.ts`、`src/app/ui/components/ConversationTimeline.tsx`。
- **验收**：超过超时的长命令不丢结果，后台完成后能唤醒会话；进程重启后能重新接管未完成 job。

### P1-4 只读子代理

详见 [subagent-design.md](subagent-design.md)（中文）。P0：管理员定义 agent、`spawn_subagent` 工具、全新上下文、只读工具子集、深度 1 与旁路轨迹；P1：管理界面、恢复与并发 / token 预算；P2：后台完成通知与 worktree 隔离的写入型子代理。

### P2 其它

- 会话 entries 绑定 pinned SHA：publish 推进 `baseSha` 后把旧工具结果标记为过期或丢弃，避免基于陈旧文件状态决策（`src/agent/pi.ts:678-683`）。
- 自适应压缩阈值样本持久化到 SQLite；会话条目超过 4 MiB 时分片或提升上限，并记录可见的上下文边界事件。
- 日预算耗尽优雅降级：返回专门错误码并以 `budget_exhausted` 收尾，而不是普通 `failed`（`src/store.ts:1036-1053`）。
- `list_turns` / `get_turn` 增加只读查询配额，避免成为死循环的合法通道（`src/agent/turn-tools.ts`）。
- 新增结构化 `progress` / `deadline` / `checkpoint` SSE 事件，UI 头部展示轮次、预算剩余与剩余时间（`src/model.ts`、`src/app/ui/components/ConversationTimeline.tsx`）。
- `gitAfterPush` 状态推进失败改为可重试的后台补偿任务；统一配置校验与运维台数值上限。
- 定时任务错过触发可选择补跑（`src/app/scheduled-tasks.ts`）。

## GitLab Webhook 驱动的事件（延期）

最初的产品在持久化对话之外还有第二条执行路径：验证 GitLab Note Hook 后将其解析为幂等的**事件**，由事件运行会话并把结果发回合并请求。该路径现已完整移除，在此记录以免设计丢失。

### 计划能力

- **Note Hook 接入** — 常量时间校验 webhook 密钥、请求体大小限制、可选的用户黑名单、忽略机器人/系统备注、幂等处理投递。
- **命令解析** — 把合并请求备注中的斜杠命令（`review`、`chat`、`explain`、`fix`、`implement`）解析为带类型的事件，授权完全在应用代码中检查（包括 `fix.enabled`、`issue.implement_enabled` 等特性开关）。
- **事件生命周期** — 持久化状态机（`queued -> preparing -> analyzing -> [fixing -> verifying] -> publishing -> completed`，以及 `failed`、`stale`、`cancelled`），运行期间续租、启动时恢复中断的事件、明确的重试规则（发布失败不自动重试，因为 GitLab 侧结果不确定）。
- **版本快照安全** — 获取 diff、准备工作区和发布时都记录并复核 MR 头提交 SHA，让过期快照以 `stale` 结束而不是部分发布。
- **评审工作流** — 校验每条发现都落在新增的 diff 行上，限制上下文大小与发现数量，把发现作为 MR 备注发布，且绝不让 Agent 直接发布。
- **修复工作流** — 只产出建议，绝不提交或推送；补丁限定在改动路径内、限制大小，并通过 `git apply --check` 与 `git diff --check` 校验。
- **实现工作流** — Issue 助手，可创建 Draft MR，但绝不合并。
- **运维界面** — 运维控制台的事件列表/详情页面、事件 CLI 命令（`events list`、`events retry`）、事件指标、轨迹与执行步骤。

### 延期原因

当前阶段专注于运维控制台中由用户驱动的持久化对话。对话已经通过显式工具覆盖仓库查看、编辑、Git 操作和 GitLab 写入，因此 Webhook 路径目前是冗余的。重新引入时需要成套恢复事件存储、Webhook/命令层、各工作流及其测试。

### 恢复时的注意事项

- 授权始终留在应用代码中；绝不信任 Webhook 载荷或 Agent 输出。
- 保持窄工具集（不提供内置 shell、edit、write）以及路径/字节限制。
- 所有 Agent 输出都视为不可信；发布到 GitLab 前再次检查授权、取消状态和版本快照。
- 恢复特性时同步恢复相关文档与集成测试。

## 计划任务：剩余的触发方式（延期）

还有两种触发方式未做：GitLab Webhook 事件触发，以及每次为任务新建独立对话（而不是在创建它的对话里执行）。见 [scheduled-tasks-design.md](scheduled-tasks-design.md)（中文）。

## 文件附件：剩余的类型（延期）

仍延期：PDF 与目录附件。见 [file-attachments-design.md](file-attachments-design.md)（中文）。
