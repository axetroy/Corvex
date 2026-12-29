---
"@axetroy/corvex": patch
---

对话流快照在 done 后不再被异步回调重建，避免无人消费的 snapshot 内存泄漏；会话删除时同步清理运行时状态 Map，避免长期运行后内存无限增长。
