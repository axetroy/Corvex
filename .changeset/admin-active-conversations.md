---
"@axetroy/corvex": minor
---

管理中心新增「运行中会话」页：实时列出所有排队/执行中的对话（用户、项目、分支、请求摘要、状态与已运行时长），每 3 秒自动刷新；列表为空时明确提示可以安全重启应用。管理员专用 API `GET /api/ops/admin/active-conversations`。
