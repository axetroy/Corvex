---
"@axetroy/corvex": patch
---

修复后台命令任务在进程刚退出时仍可能读到 null 退出码的残余竞态：poll 现在等待 close 处理器写回真实退出码后再读取状态。