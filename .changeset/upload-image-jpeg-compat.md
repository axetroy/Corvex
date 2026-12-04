---
"@axetroy/corvex": patch
---

上传图片统一编码为 JPEG（此前优先 WebP）。llama.cpp 等 OpenAI 兼容端点的 STB 解码器不支持 WebP，会把 base64 图片拒为 400 "Failed to load image or audio file"；JPEG 兼容性最好。同时把视觉测试失败文案改为准确提示：5xx + speculative batch 是 llama.cpp 投机解码与多模态冲突的已知问题，需在模型服务端关闭 --spec-type draft-*。
