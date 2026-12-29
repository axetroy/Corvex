---
"@axetroy/corvex": patch
---

执行后端的辅助进程（taskkill / docker rm）统一走 spawnBestEffort：忽略启动失败与 'error' 事件，避免未处理异常崩溃 Corvex 进程。
