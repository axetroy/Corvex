---
"@axetroy/corvex": patch
---

修复畸形 Cookie（非法百分号编码）导致请求 500 的问题，解码失败按空值处理。