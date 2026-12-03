---
"@axetroy/corvex": patch
---

缓存会话 tmp 目录大小（10 秒 TTL），避免每条命令前都递归遍历整棵 tmp 树。