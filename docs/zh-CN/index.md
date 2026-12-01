---
layout: home

hero:
  name: Corvex
  text: 自托管 GitLab 代码协作代理
  tagline: 围绕代码持续对话——阅读、编辑、推理，全部运行在你掌控的单一私有进程里。
  actions:
    - theme: brand
      text: 快速开始
      link: /zh-CN/guide
    - theme: alt
      text: 使用运维台
      link: /zh-CN/console
    - theme: alt
      text: 在 GitHub 上查看
      link: https://github.com/axetroy/Corvex

features:
  - title: 持久化对话
    details: 绑定仓库分支与固定提交，逐字流式回复。思考、工具调用、轨迹、调用记录与统计都保存在 SQLite，重启后仍在。
  - title: 不只是聊天框
    details: 在对话旁查看逐文件变更、只读提交图谱、按请求检查上下文，并打开固定工作树的文件面板。
  - title: 有界的仓库工具
    details: 读写文件、在对话专用 worktree 上执行有界 Git 命令，只在你明确要求时写入 GitLab；每个工具都限定在对话的项目内。
  - title: 子代理委派
    details: 为探查、审查、调研或第二意见启动全新上下文的子代理。它们工具集收窄、实时展示过程，只回传有界报告。
  - title: 长任务基础
    details: 带轮次/Token 硬预算自动续跑、磁盘检查点与交接状态、后台完成通知，以及重启后可恢复的轮次。
  - title: 技能与斜杠命令
    details: 按需加载可信 SKILL.md 指令，管理全局与个人技能并用内容哈希校验，只暴露管理员声明的固定命令，绝不开放任意 shell。
  - title: 按用户的 GitLab 权限
    details: OAuth2 登录，各用各的令牌。项目范围就是登录用户可见的范围，服务不持有共享读写 PAT。
  - title: 自托管与私有
    details: 单一 Server 进程，SQLite + 本地 Git 镜像。用 Docker Compose 部署，数据留在自己的存储，放在 HTTPS 之后。
---

## 为什么选择 Corvex

Corvex 把 GitLab 仓库变成可长期协作的伙伴。每段对话固定到分支头，由单一 Server 进程内联执行并持久化，让模型看到自己真实的过往工具调用，而不只是它说过的文本。授权、路径守卫、GitLab 写入与预算限制都在 Corvex 代码里——模型提议，Corvex 决定。

## 你可以做什么

- **理解代码库** —— 委派只读探查，得到简洁、带来源的汇报，而不污染主上下文。
- **做可审查的改动** —— 在固定 worktree 里编辑文件、查看差异，只在你要求时提交并推送。
- **运行有界命令** —— 开启执行后，在沙箱或本地后端运行命令，带实时终端与单命令停止。
- **让长任务不跑偏** —— 检查点、交接文档、预算与后台通知让小时级工作可恢复。

## 几分钟内开始

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm start              # 等同于 `pnpm start -- server`
```

不再有配置文件：存储默认为 `~/.corvex`，数据库为 `~/.corvex/state/corvex.db`；启动覆盖通过 `CORVEX_*` 环境变量（或 `--env <path>`）提供。旧版 `./data` 数据会在首次启动时迁移到 `~/.corvex`。打开 `/ops`，完成 GitLab OAuth2 安装，添加模型供应商，然后发起对话。完整流程见[快速开始](./guide)，全部配置项见[配置参考](./configuration)。