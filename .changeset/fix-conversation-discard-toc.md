---
"@axetroy/corvex": patch
---

防御性修复：`discardConversationChanges` 在异步 Git 操作前再次校验会话无活跃轮次，消除检查与破坏性操作之间的残留 TOCTOU 窗口，落地「运行中禁止丢弃/还原」不变量。
