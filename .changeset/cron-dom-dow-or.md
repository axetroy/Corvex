---
"@axetroy/corvex": patch
---

修复 cron 在「日」和「星期」同时受限时误用 AND 的问题，改为 vixie-cron 标准的 OR 语义。