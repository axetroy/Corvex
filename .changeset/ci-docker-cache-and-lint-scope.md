---
"@axetroy/corvex": patch
---

CI：docker-publish 新增 QEMU 与 GHA 构建缓存，并将 test 加入需求；lint/typecheck 仅在 ubuntu-latest 执行，build 前置后 test 改用纯 vitest 避免重复构建 UI。
