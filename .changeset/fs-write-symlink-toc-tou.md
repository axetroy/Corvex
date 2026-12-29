---
"@axetroy/corvex": patch
---

fs-write 在写入前再次 lstat 检查符号链接，避免 resolveWorktreePath 与 writeFileFs 之间的 TOCTOU 竞态导致写入越界。
