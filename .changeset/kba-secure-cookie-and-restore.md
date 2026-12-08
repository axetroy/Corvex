---
"@axetroy/corvex": patch
---

修复知识问答门禁的两个缺陷：① 校验凭证时不再使用构造时快照的 secure 判定——之前 HTTPS 部署下答题写入 `__Host-corvex_kba` 后，门禁用旧值去读 `corvex_kba`，导致通过答题仍反复 403；② 修复题库配置重启后无法从 SQLite 恢复的问题——`normalize` 现在接受已存的答案哈希并沿用配置版本，重启不再让门禁失效或使已通过凭证作废。

新增回归测试覆盖「构造后经 applyStored 写入 HTTPS 回调地址」的时序与题库持久化。
