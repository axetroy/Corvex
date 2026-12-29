---
"@axetroy/corvex": patch
---

服务关闭时若运行中轮次在超时后仍未收敛，先 abort 所有运行中的轮次 controller，再回收工作区，避免 worktree 被删除时轮次仍在执行 git 操作。
