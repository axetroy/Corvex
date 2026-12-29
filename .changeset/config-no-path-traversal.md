---
"@axetroy/corvex": patch
---

配置启动时拒绝 `CORVEX_STORAGE_ROOT` / `CORVEX_DATABASE` 含 `..` 路径段，防止通过环境变量将数据写入预期目录之外。
