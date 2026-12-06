---
"@axetroy/corvex": patch
---

CI/CD 加固：GitHub Actions 第三方 action 固定到 commit SHA，为 jobs 增加 timeout-minutes，并最小化 workflow 权限（packages:write 仅授予发布 job）。
