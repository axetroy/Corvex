---
"@axetroy/corvex": patch
---

修复 Docker 镜像构建：在依赖安装前复制 `patches/` 目录，避免补丁文件缺失导致构建失败。
