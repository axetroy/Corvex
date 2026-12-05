---
"@axetroy/corvex": patch
---

把 `context-inspect` 与 `context-observe` 合并成单个 `context` 扩展：压缩前快照、失败次数和事件 id 收回扩展内部，宿主只消费一个事件出口。上下文页、压缩提示与失败兜底的行为不变，并补齐压缩前后通知与快照的回归测试。
