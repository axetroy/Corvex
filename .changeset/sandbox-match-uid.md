---
"@axetroy/corvex": patch
---

沙箱容器进程改为使用与 Corvex 相同的 uid/gid。此前固定沿用镜像的 node 用户（uid 1000），在 Corvex 以 root 运行的部署中，bind mount 进来的 worktree / exec-tmp / exec-cache 目录均为 root 拥有，沙箱连 /tmp 都无法读写，yarn install 报 EACCES: /tmp/.config/yarn。
