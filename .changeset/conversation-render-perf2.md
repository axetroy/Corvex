---
"@axetroy/corvex": patch
---

进一步优化长会话渲染：每条消息气泡加 CSS 隔离（contain: layout style paint），滚动时只重排视口内消息；侧栏会话列表项用 useMemo 缓存，避免 App 每 15s 刷新 tick 时重建全部列表项。