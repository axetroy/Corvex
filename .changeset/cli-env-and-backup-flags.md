---
"@axetroy/corvex": patch
---

CLI 边界修复：`--env` 支持 `--env=<path>` 形式；`server` 命令拒绝未知标志；`backup --database/--output` 缺少值时报错而非 fallback 空路径。
