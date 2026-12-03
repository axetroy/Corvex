---
"@axetroy/corvex": patch
---

将 `store.ts`（3951 行）中 17 个无状态纯函数 helper（行解析、序列化、脱敏与限长）抽出到 `store/helpers.ts`，`AppStore` 类与其 58 处外部引用路径不变，store.ts 降到 3631 行。