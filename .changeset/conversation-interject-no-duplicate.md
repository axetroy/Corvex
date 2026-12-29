---
"@axetroy/corvex": patch
---

对话插话投递超时后若 steer.send 仍在飞行，丢弃晚到结果，避免调用方已视为不可用而文本仍被模型消费导致重复投递。
