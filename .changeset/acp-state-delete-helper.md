---
"@axetroy/corvex": patch
---

还原检查点、派生会话与删除会话三处改为复用 `deleteAcpState`，压缩状态的清理 SQL 只保留一处定义，避免新增会话生命周期路径时漏清缓存。
