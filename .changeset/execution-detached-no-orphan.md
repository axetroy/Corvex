---
"@axetroy/corvex": patch
---

后台 detached 命令不再 unref 子进程，进程退出时通过 SIGTERM/SIGINT 监听器统一杀掉 tracked 子进程；poll() 中通过 proc starttime 检查 PID 重用，避免孤儿 job 永远为 running。
