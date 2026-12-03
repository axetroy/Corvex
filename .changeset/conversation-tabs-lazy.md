---
"@axetroy/corvex": patch
---

对话页的 trace/stats/records 三个次级子标签改为懒加载，首屏不再下载它们依赖的 cytoscape/mermaid 链（约 430KB+），只在用户点开对应标签时按需加载。