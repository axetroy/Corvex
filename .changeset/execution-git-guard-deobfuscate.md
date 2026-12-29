---
"@axetroy/corvex": patch
---

对话自由命令的 git 守护：分词前移除 shell obfuscation 字符（引号、反斜杠），防止 `g'i't` / `g\it` 等绕过 git commit/push 拦截，所有提交均必须走绑定会话 ref 与签名 trailer 的 git_commit / git_push 工具。
