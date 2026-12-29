---
"@axetroy/corvex": patch
---

对话运行时缓存（followUpBackoff / workspaceSizeCheckedAt / followUpAttempts）在工作区被淘汰或服务关闭时清理，避免长期运行后 Map 无限增长。
