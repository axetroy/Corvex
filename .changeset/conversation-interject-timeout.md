---
"@axetroy/corvex": patch
---

对话插话投递加 30 秒超时：Pi SDK deliver 若长期不响应，interject 不再永久挂起占用 HTTP 连接，改为返回不可用。
