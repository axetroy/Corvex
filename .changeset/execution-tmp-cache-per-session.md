---
"@axetroy/corvex": patch
---

执行后端临时目录大小缓存改为按会话 ID 键（conversationId:path），避免不同会话共享相同 tmpPath 时互相读取/覆盖对方的大小记录。
