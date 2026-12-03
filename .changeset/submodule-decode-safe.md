---
"@axetroy/corvex": patch
---

修复 `.gitmodules` 含非法百分号编码时子模块解析抛错、拖垮整轮的问题，改为跳过该条目。