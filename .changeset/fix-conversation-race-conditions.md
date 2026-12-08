---
"@axetroy/corvex": patch
---

修复对话模块的并发与状态一致性缺陷：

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
