---
"@axetroy/corvex": patch
---

统一「模型无响应超时」与「模型请求超时」的终态：两者均以 `TimeoutError` 归入 `timed_out`，明确二者以先到者为准及旧运行时设置不会随升级覆盖默认值，并补齐长工具执行与 Runner 终态的回归测试。
