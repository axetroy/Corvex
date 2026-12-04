---
"@axetroy/corvex": patch
---

模型视觉测试改用 16x16 不透明彩色 PNG 作探测图。此前的 1x1 全透明 PNG 是退化输入，部分推理管线解码时会报 "decode() failed: failed to process speculative batch"，导致明确支持视觉的模型测试永远失败；同时移除没有证据的 max_tokens 根因断言与冗余字段。
