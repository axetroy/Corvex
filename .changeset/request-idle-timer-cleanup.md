---
"@axetroy/corvex": patch
---

修复单次模型请求空闲计时器在请求结束后未释放的问题：工具执行或 SDK 自动重试期间不再被旧计时器误中止，并确保超时轮次稳定归入 `timed_out` 而非普通 `failed`。
