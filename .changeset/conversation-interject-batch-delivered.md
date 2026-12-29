---
"@axetroy/corvex": patch
---

对话插话通道：SDK 一次批量送达多条插话时，Runner 会逐条移除本轮缓冲队列，避免幽灵条目阻塞后续插话；已立即送达（handled）的插话不再入队。
