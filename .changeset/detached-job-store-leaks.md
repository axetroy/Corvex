---
"@axetroy/corvex": patch
---

修复后台命令存储的内存泄漏与文件描述符泄漏：job 正常完成时清理 settled/stopped 条目，spawn 失败时回收输出文件 FD。
