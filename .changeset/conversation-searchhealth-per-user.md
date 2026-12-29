---
"@axetroy/corvex": patch
---

搜索健康状态改为按对话 owner 隔离（每轮按 ownerUserId 新建 SearchHealth 实例），避免跨用户共享 cooldown/失败计数，一个用户的搜索失败不再影响他人。
