---
"@axetroy/corvex": patch
---

DOMPurify 升级至 3.5.1，修补 SAFE_FOR_TEMPLATES 嵌套 form 绕过（GHSA-hrxw-jjj6-2g2j，high）与 IN_PLACE 相关漏洞，通过 pnpm-workspace.yaml override 统一 monaco-editor / @ant-design/x-markdown / mermaid 三条传递路径。
