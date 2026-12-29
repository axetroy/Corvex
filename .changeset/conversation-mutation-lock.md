---
"@axetroy/corvex": patch
---

对话破坏性操作（discard/restore/fork）新增对话级 mutation 锁：检查与写入之间串行化，操作期间阻止新轮次启动，避免 TOCTOU 竞态导致的 worktree 损坏或改动丢失。
