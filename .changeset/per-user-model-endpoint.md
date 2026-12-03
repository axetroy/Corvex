---
"@axetroy/corvex": patch
---

会话现在优先使用当前生效模型（含用户个人供应商）的 Base URL 与模型名，配置值仅作兜底，避免个人供应商的 key 连到全局端点。