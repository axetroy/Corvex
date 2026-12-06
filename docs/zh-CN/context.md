# 上下文管理

当一轮对话产生的内容远超模型上下文窗口时，Corvex 依靠多层机制保持对话可用，而不是只做一次截断：

1. **请求预算**限制单次请求注入多少早期历史与工具输出。
2. **ACP 折叠**把较早的内容交给模型写成摘要。
3. **SDK 安全网**在接近物理窗口上限时压缩，作为折叠未及时触发的兜底。
4. **滚动摘要**跨请求保留被裁剪掉的对话轮次。

主动折叠由 [acp-kernel](https://github.com/ranxianglei/acp-kernel) 这个无状态压缩库负责；Corvex 负责模型调用、持久化、工具注册与脱敏，不再提供内置的替代引擎。

## 折叠流程

每轮开始、历史注入 Pi 会话之前，Corvex 会：

- 从 `conversation_acp_state` 读取该会话的压缩状态与内容缓存；
- 统计真实输入 token（失败时回退到保守估算），并只调用一次 `core.processTurn()`；
- 当内核建议折叠时注入有界的上下文提示，并为本轮注册 `compress`、`decompress`、`search_context` 与 `acp_status` 工具。

模型调用 `compress` 后，引擎用 `core.applyCompression()` 应用折叠。模型写的摘要在写入前会先脱敏。折叠成功时会写入 SDK 原生的 `compaction` 检查点，并把同一份摘要作为 `compactionSummary` 返回，让对话轮次直接复用，不必再让模型重新总结被折叠的轮次。

提示只是建议，Corvex 不假设模型一定会照做。轮次结束时，如果之前注入的提示仍处于待处理状态（内核只在折叠落地或用量明显回落时清除该标记），或者上下文占用已经达到紧急线，宿主会自己写摘要并套用一次折叠。这次兜底折叠复用同一条 `compress()` 路径，因此同样会脱敏、持久化并写入 `compaction` 检查点，只是多一条独立的上下文提示。兜底折叠失败只记日志，下一轮会再试一次。

压缩状态带有模型与窗口指纹。派生会话不会复制状态，而是按复制来的历史重建引用映射。待处理提示标记就存在同一份状态里，所以还原检查点或切换模型会连同压缩状态一起重置兜底计数。同一会话的所有读改写由进程内锁串行化，并发轮次与子代理不会互相覆盖。内核异常时一律 fail-open：原样发送请求消息。

## 相关设置

这些运行时设置集中在管理中心的「上下文治理」菜单，并按预算、压缩、上限与观测拆成可折叠分组；完整类型与范围见[配置参考](./configuration.md)。

| 分组 | 键 |
|---|---|
| 与引擎无关的预算 | `max_input_tokens`、`history_token_budget`、`turn_tool_result_bytes`、`auto_context_tune`、`agent_overflow_retry_attempts` |
| SDK 安全网 | `compaction_reserve_tokens`、`compaction_keep_recent_tokens` |
| 历史摘要 | `summary_enabled`、`daily_token_budget` |
| 上限 | `git_tool_call_limit`、`task_max_rounds`、`task_max_output_tokens`、`task_max_rounds_hard`、`task_max_output_tokens_hard`、`max_tool_calls_hard` |
| 观测 | `context_inspect_enabled`、`context_inspect_max_items`、`context_inspect_max_preview_chars` |

## 可观测性

对话的「上下文」面板按请求展示窗口占用、估算 token、SDK 压缩阈值与缓存命中率，并显示活跃摘要块数与已压缩 token 总数。折叠产生的上下文提示与时间线里的其它过程事件一样展示。

所有摘要、提示与快照在进入 SQLite 或 UI 前都会经过统一的脱敏与大小限制。

## 离线上下文报告

`context-report` 在已有会话上重放 ACP 判定逻辑，不调用模型、也不修改会话：

```sh
pnpm start -- context-report --min-turns 10 --limit 20 --output context-report.md
```

报告列出每个会话的估算 token、上下文占用、内核是否会提示折叠、可压缩 token 数与活跃块数。若存在持久化会话条目，token 统计会优先使用它（因为其中包含工具结果）；旧会话则回退到已存正文。其它 CLI 命令见[运行与运维](./operations.md)。

## 安全边界

- 宿主机绝对路径永不进入模型上下文；仓库文件使用 `worktree://` 虚拟路径。
- 摘要按不可信历史数据处理，写入前脱敏。
- SDK 近窗口压缩与物理窗口超限重试仍然存在。
- `acp-kernel` 采用 MIT 许可并附带署名条款，见 [README](https://github.com/axetroy/Corvex/blob/main/README.zh_CN.md)。
