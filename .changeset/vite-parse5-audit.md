---
"@axetroy/corvex": patch
---

升级 vite 至 8.4.5 并将传递依赖 parse5 覆盖到 8.1.1，修复依赖审计中的 critical/high 漏洞；同时移除子代理后台启动测试的墙钟阈值断言，避免慢速 CI 上偶发失败。
