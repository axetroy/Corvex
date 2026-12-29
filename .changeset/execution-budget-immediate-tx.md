---
"@axetroy/corvex": patch
---

模型预算预留（token/费用）事务改用 BEGIN IMMEDIATE，避免并发预留时因 deferred 事务导致预算被静默超支。
