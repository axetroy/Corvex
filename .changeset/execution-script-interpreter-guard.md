---
"@axetroy/corvex": patch
---

run_command 禁止通过脚本解释器（bash/sh/python/node 等）执行脚本文件，防止绕过 git 写入禁令；run_skill_command 的预置命令免此限制。
