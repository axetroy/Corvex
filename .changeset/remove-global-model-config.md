---
"@axetroy/corvex": patch
---

移除全局 `config.agent.baseUrl` / `config.agent.model` 及 `CORVEX_MODEL_BASE_URL` / `CORVEX_MODEL_NAME` / `CORVEX_MODEL_API_KEY` 环境变量兜底；模型连接参数（Base URL、模型名、API Key）现在只来自控制台模型目录中当前生效的供应商/模型，没有可用 API key 时给出可操作的错误提示。
