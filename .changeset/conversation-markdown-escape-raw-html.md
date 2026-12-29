---
"@axetroy/corvex": patch
---

对话气泡 Markdown 移除 XMarkdown 的 escapeRawHtml，让 marked.js 正常解析行内强调（`**粗体**`等）语法；XSS 防护仍由下游 DOMPurify 提供。
