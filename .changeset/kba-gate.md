---
"@axetroy/corvex": minor
---

新增站点级知识问答门禁（Knowledge-based Authentication）：管理中心可启用并设置 3 个问题、提示与答案；答案只以服务端主密钥 HMAC 存储、接口不回显。访客在 GitLab OAuth 之前需答对全部 3 题，通过后获得独立的 30 天签名 Cookie（含配置版本，改配置或停用即失效）；未通过前所有运维接口返回 403，前端统一渲染答题页。
