---
"@axetroy/corvex": patch
</think>移除 `ConversationRunner` 中五处死代码：`this.running` 以 `turnId` 为键，`has(conversationId)` 几乎恒为 false，`hasActiveTurn` 已覆盖同一意图。
