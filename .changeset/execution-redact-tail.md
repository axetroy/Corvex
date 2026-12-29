---
"@axetroy/corvex": patch
---

run_command 流式脱敏加 trailing tail：前一块若截在敏感 token 中间，与下一块拼接再脱敏，避免凭证跨 chunk 泄露到 SSE/前端；命令完成后完整输出仍再次脱敏。
