---
"@axetroy/corvex": patch
---

wait_exec 轮询传入 turn AbortSignal：turn 被取消时提前返回，不再继续轮询达最大超时，也不再对已取消的轮次 markNotified 注入结果。
