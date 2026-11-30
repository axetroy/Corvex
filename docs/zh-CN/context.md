# 上下文管理

当一轮对话产生的内容远超模型上下文窗口时，Corvex 依靠多层机制保持对话可用，而不是只做一次截断：

1. **请求预算**限制单次请求注入多少早期历史与工具输出。
2. **上下文引擎**把较早的内容折叠成由模型自己撰写的摘要。
3. **SDK 安全网**在接近物理窗口上限时仍会压缩，作为引擎未及时处理的兜底。
4. **滚动摘要**跨请求保留被裁剪掉的对话轮次。

引擎通过 `agent.context_engine` 选择。

## 引擎

| 取值 | 行为 |
|---|---|
| `acp-kernel`（默认） | 主动折叠交给 [acp-kernel](https://github.com/ranxianglei/acp-kernel) 这个无状态压缩库；Corvex 负责模型调用、持久化、工具注册与脱敏。 |
| `corvex` | 回退方案：只保留 Pi SDK 的近窗口压缩，没有主动折叠、微压缩或自适应阈值。 |

修改运行时设置后，后续轮次立即生效，无需重启或迁移数据。模型或上下文窗口变化时，已有的 ACP 状态会自动失效。

## ACP 引擎如何工作

每轮开始、历史注入 Pi 会话之前，Corvex 会：

- 从 `conversation_acp_state` 读取该会话的压缩状态与内容缓存；
- 统计真实输入 token（失败时回退到保守估算），并只调用一次 `core.processTurn()`；
- 当内核建议折叠时注入有界的上下文提示，并为本轮注册 `compress`、`decompress`、`search_context` 与 `acp_status` 工具。

模型调用 `compress` 后，引擎用 `core.applyCompression()` 应用折叠。模型写的摘要在写入前会先脱敏。折叠成功时会写入 SDK 原生的 `compaction` 检查点，并把同一份摘要作为 `compactionSummary` 返回，让对话轮次直接复用，不必再让模型重新总结被折叠的轮次。

压缩状态带有模型与窗口指纹。派生会话不会复制状态，而是按复制来的历史重建引用映射。同一会话的所有读改写由进程内锁串行化，并发轮次与子代理不会互相覆盖。内核异常时一律 fail-open：原样发送请求消息。

## 相关设置

以下是管理中心「上下文治理」菜单中可编辑的运行时设置；完整类型与范围见[配置参考](./configuration.md)。

| 键 | 用途 |
|---|---|
| `context_engine` | 选择 `acp-kernel` 或 `corvex` 回退方案。 |
| `context_window` / `max_input_tokens` | 模型窗口与单次请求的输入硬上限。 |
| `history_token_budget` | 重新注入早期历史的 token 预算。 |
| `turn_tool_result_bytes` | 单轮累计工具输出的软提示阈值。 |
| `compaction_reserve_tokens` / `compaction_keep_recent_tokens` | SDK 压缩输出预留与保留的最近 token。 |
| `summary_enabled` | 持久化被裁剪历史的滚动摘要。 |

`compaction_trigger_percent` 与 `compaction_dynamic_threshold` 为旧版本兼容和 A/B 报告保留，不再驱动任一套引擎的运行时压缩。

## 可观测性

对话的「上下文」面板按请求展示窗口占用、估算 token、SDK 压缩阈值与缓存命中率。启用 `acp-kernel` 时还会显示活跃摘要块数与已压缩 token 总数。折叠产生的上下文提示与时间线里的其它过程事件一样展示。

所有摘要、提示与快照在进入 SQLite 或 UI 前都会经过统一的脱敏与大小限制。

## 离线 A/B 对比

`context-ab` 在已有会话上重放判定逻辑，不调用模型、也不修改会话：

```sh
pnpm start context-ab --config configs/config.yaml --min-turns 10 --limit 20 --output context-ab.md
```

报告列出每个会话的估算 token、回退引擎的静态阈值与压缩判定，以及 ACP 引擎的上下文占用、提示判定与可压缩 token 数。若存在持久化会话条目，token 统计会优先使用它（因为其中包含工具结果）；旧会话则回退到已存正文。其它 CLI 命令见[运行与运维](./operations.md)。

## 安全边界

- 宿主机绝对路径永不进入模型上下文；仓库文件使用 `worktree://` 虚拟路径。
- 摘要按不可信历史数据处理，写入前脱敏。
- 即使启用 `acp-kernel`，SDK 近窗口压缩与物理窗口超限重试仍然存在。
- `acp-kernel` 采用 MIT 许可并附带署名条款，见 [README](https://github.com/axetroy/Corvex/blob/main/README.zh_CN.md)。
