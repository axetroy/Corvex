---
"@axetroy/corvex": patch
---

预算耗尽硬熔断时同时 abort 执行后端 signal，使已在运行的 run_command 子进程被 kill，避免长命令继续占用沙箱/宿主资源。
