---
"@axetroy/corvex": patch
---

优化 `getConversation`：用两个聚合 CTE 一次取回轨迹/步骤统计，去掉每条消息 5 个相关子查询，长会话打开更快。