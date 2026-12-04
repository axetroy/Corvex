---
"@axetroy/corvex": patch
---

修复 Agent 提交后 Git 图谱与远端分支仍出现「Corvex conversation changes <会话 ID>」占位提交的问题：正式提交现在跳过占位存档链、以第一条真实提交为父，并在提交后采纳为会话 ref 与工作区 HEAD。
