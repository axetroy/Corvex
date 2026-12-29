---
"@axetroy/corvex": patch
---

配置校验不再从 NODE_ENV 推断开发模式，仅认 CORVEX_DEV=1，避免生产容器因环境变量残留而意外开启不安全的本地命令后端。
