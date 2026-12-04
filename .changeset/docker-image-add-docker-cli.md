---
"@axetroy/corvex": patch
---

Docker 镜像新增 `docker-cli` 包（Alpine `docker-cli`），使 sandbox 执行后端在容器内可直接通过 `docker run` 创建沙箱容器，无需宿主上额外安装 docker 客户端。
