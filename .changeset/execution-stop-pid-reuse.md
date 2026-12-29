---
"@axetroy/corvex": patch
---

后台 detached 命令 stop() 前验证 /proc/<pid>/stat starttime：若 PID 被 OS 重用，拒绝发送 SIGKILL，避免误杀无关进程组。
