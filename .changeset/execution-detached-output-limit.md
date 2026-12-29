---
"@axetroy/corvex": patch
---

后台 detached 命令输出写盘设上限：改用 pipe 方式手动控制写入字节数，超过 maxOutputBytes 停止写入并标记 truncated，防止跑失控的后台命令填满宿主磁盘。
