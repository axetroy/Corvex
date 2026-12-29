---
"@axetroy/corvex": patch
---

run_command background 模式走完整受控链路：guardSessionTmp 校验临时目录、onExecStart 注册单命令停止回调、job 完成后补齐 onExecEnd / onExecuted（审计）与 done 事件，不再提前发 done 误导前端。
