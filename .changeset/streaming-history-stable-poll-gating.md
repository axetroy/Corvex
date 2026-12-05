---
"@axetroy/corvex": patch
---

流式输出时历史气泡不再每 60ms 重算，空闲会话与后台标签页停止 followups/详情轮询，降低长对话的 CPU 与请求开销。