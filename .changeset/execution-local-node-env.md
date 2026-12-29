---
"@axetroy/corvex": patch
---

本地与后台命令执行后端不再继承 Corvex 主进程的 `NODE_ENV`，与沙箱容器保持一致，避免主进程的 production 设置让命令安装依赖时跳过 devDependencies。
