---
"@axetroy/corvex": patch
---

优化长会话的前端渲染性能：助手 Markdown 改为 memo 组件（历史消息不再随流式刷新/轮询重复解析），派生的消息/气泡/轮次导航数组用 useMemo 缓存，子代理按轮次预分组，滚动处理用 requestAnimationFrame 节流以减少强制重排。