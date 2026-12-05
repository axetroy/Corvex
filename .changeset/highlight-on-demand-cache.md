---
"@axetroy/corvex": patch
---

代码块高亮改为按需加载样式并缓存结果：首屏不再下载 highlight.js 全局主题，流式输出期间跳过重复高亮，正文落定后再着色。
