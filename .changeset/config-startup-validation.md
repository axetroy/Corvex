---
"@axetroy/corvex": patch
---

配置启动校验增强：server.listen 必须是 host:port；execution.sandbox.socket 必须是绝对路径或 unix:// URL；memory 必须是 Docker 语法；readOnlyMounts 必须是绝对路径且不含逗号空格，防止错误配置在启动后才暴露。
