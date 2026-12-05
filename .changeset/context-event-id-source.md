---
"@axetroy/corvex": patch
---

压缩提示与扩展事件改为共用同一个事件 id 生成器。此前扩展内部与宿主兜底各有一套计数器，SDK 先发 compaction_start 再发压缩预备事件时两条提示会拿到不同 id，界面上可能多出一条气泡。
