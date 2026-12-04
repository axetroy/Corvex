---
"@axetroy/corvex": patch
---

视觉模型测试加固：`max_tokens` 从 1 放宽到 32（避免视觉推理管线的 speculative batch 报错），请求超时从 15s 放宽到 60s；失败文案区分"连接失败"与"视觉测试失败"，并明确 5xx + decode/speculative-batch 错误是供应商推理管线问题而非模型不支持视觉。
