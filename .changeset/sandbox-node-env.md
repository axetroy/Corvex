---
"@axetroy/corvex": patch
---

沙箱容器不再强制注入 `NODE_ENV=production`，避免 npm / yarn 安装依赖时跳过 devDependencies。
