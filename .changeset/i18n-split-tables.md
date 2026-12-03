---
"@axetroy/corvex": patch
---

将 2191 行的 `i18n.ts` 拆分为薄聚合 `i18n.ts`（43 行）加 `i18n.en.ts`（英文表）与 `i18n.zh.ts`（中文表），降低单文件认知负担，`Copy` / `CopyTextKey` / `en` / `zhCN` 导出契约与 54 处引用路径均不变。