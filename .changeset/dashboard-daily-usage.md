---
"@axetroy/corvex": patch
---

仪表盘「模型调用」卡片替换为「每日用量」：展示当日已用 token 与费用（含未结算预留）及相对每日预算的百分比进度条；调用次数等指标继续由 `/metrics` 与单个会话的「统计」页签覆盖，`model_call_metrics` 表与 Prometheus 导出保持不变。
