---
"@axetroy/corvex": patch
---

沙箱后端不再把全部主进程环境变量透传给 docker 客户端，仅保留 PATH/HOME/TZ 等必要项，避免密钥、代理等敏感变量泄露。
