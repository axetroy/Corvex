---
"@axetroy/corvex": patch
---

Docker 构建上下文忽略 `.env.*`、`deploy/certs`、`workspaces`、`mirrors`、`*.pem`、`*.key`，避免密钥与运行时目录被送入镜像构建。
