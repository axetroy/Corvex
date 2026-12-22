---
"@axetroy/corvex": patch
---

修复慢模型持续流式输出时在 120 秒被硬中断的问题：`agent_request_timeout` 改为随模型活动续期的空闲超时（默认 300 秒），并把真正的空闲超时以 `TimeoutError` 上报为 `timed_out` 终态。
