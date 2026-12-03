---
"@axetroy/corvex": patch
---

Monaco 控制台改为仅加载编辑器核心与 Monarch 基础语言，移除无用的 TS/JSON/CSS/HTML 语言服务 worker，按需打开 diff/代码视图的下载体积从约 11MB 降到约 3MB，构建产物总体积从约 19MB 降到约 9MB。