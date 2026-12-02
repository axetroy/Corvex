---
"@axetroy/corvex": patch
---

修复后台命令任务偶发返回 null 退出码的问题，poll 现在会等待子进程真实退出码写回后再读取状态。