# Agent 能力

对话统一为可读可写。每个工具都绑定到对话的项目与 worktree，所有 Agent 输出都按不可信数据处理。轮次执行与安全模型见[架构与工作流程](./architecture)。

## 文件

有界的只读工具（`read_file`、`read_dir`、`tree`、`glob`、`stat`、`git_grep`、`search_text`）与有界的写入工具（`write_file`、`edit_file`、`delete_file`、`move_file`、`copy_file`）。

- `search_text` 可为每条匹配附带带行号的有界上下文代码帧。
- 仓库路径必须使用相对路径；只有可信 Skill 根目录允许绝对路径。
- 改动提交到项目镜像的会话 ref（`refs/conversations/<id>`），工作区被清理后仍会恢复；永不推送到 GitLab 分支。

## Git

与 Git 命令一一对应的工具集，限定在当前对话的 worktree 与本地项目镜像：`git_status`、`git_log`、`git_show`、`git_diff`、`git_branches`、`git_clone`、`git_branch`、`git_checkout`、`git_pull`、`git_sync`、`git_merge`、`git_commit`、`git_push`、`git_rebase`、`git_cherry_pick`、`git_revert`。不接受任意 URL/远端，也没有强制推送。

- 轮末自动保存把改动写入 `refs/conversations/<id>`，这是类似 stash 的本地存档，信息是通用的，永远不会推送。
- `git_commit` 基于存档改动、用你写的真实信息（省略 `message` 时由系统根据 diff 生成）创建正式提交并返回其 SHA；正式提交的父提交跳过占位存档链，并被采纳为会话 ref 与工作区 HEAD，因此 Git 图谱与远端历史都不会出现通用的「Corvex conversation changes」信息；只有正式提交允许推送。
- `git_push` 把该 SHA（或显式给出的完整 SHA）快进推到指定远端分支，省略 `sha` 时会先创建带真实信息的正式提交；推送成功后由 hook 清理存档与正式提交 ref 并推进同步基线。
- 保存改动后 worktree 会 detached 到存档提交，`git_rebase` / `git_merge` 面对干净工作区。只 commit 时改动仍显示在「更改」里，push 成功后该列表清空。
- Git 工具不会创建合并请求；用户要求发起 MR 时，先用 `list_merge_requests` 查重，再调用 `create_merge_request`。
- 可选参数：`git_log.ref` 与 `git_branches.remote` 可在 `git_sync` 后查看更新过的 `origin/*`；`git_merge.mode=ff-only` 让已发布分支在合入更新后仍可快进推送；`git_show.statOnly` 对大提交只返回元信息与改动统计；`git_branch.startPoint` 从指定的可见提交或分支新建分支；`git_cherry_pick.appendSource` 在提交信息里记录来源 SHA；`git_push.newBranch` 把改写后的历史推到新分支。工具永不提供强制推送参数。

## GitLab

项目与分支发现、读取 Issue/MR 及其变更与讨论，以及 Issue/MR 的创建、更新、关闭、评论等生命周期操作。所有写操作都需要用户明确意图，固定绑定到对话的项目；删除、合并、批准等不可逆或公开动作在工具描述中明确标注。

## 命令与联网

在「设置 → 执行环境」开启后，对话还会获得 `run_command`：自由命令在固定 worktree 中经配置的后端运行（生产用容器沙箱，开发可用本地后端），有命令长度、超时与输出上限；对话过程块里实时显示终端输出，并可单独停止某条命令而不取消整轮。

技能还可以在 frontmatter 的 `corvex-commands` 里声明固定命令，并用 `corvex-commands-enabled` 开启；模型通过 `run_skill_command` 调用时，声明的命令字符串经同一后端执行，限额、脱敏与终端展示完全一致，模型不能提供命令文本，也不会把用户输入插值进命令。

`web_fetch` 默认开启，只读且限定公共 HTTP(S) 主机，私有/保留地址始终拦截。`web_search` 同样默认开启，用综合健康分对多个免费后端排序（keyless 后端无需 API Key，可选 Key 提升配额，TinyFish/TinySearch 需要 API Key）；查询发往所选引擎，限流后端会冷却。可在「设置 → 搜索」关闭，并管理后端顺序与 API Key。

技能属于可信指令目录，不是访问控制边界。

## 子代理

模型可通过 `spawn_subagent` 把一段自包含调研委派给全新上下文的子代理。子代理工具集收窄、不能再委派，只回传有界报告。委派模型与限额见[架构与工作流程](./architecture)。

## 后续阅读

- 阅读[架构与工作流程](./architecture)了解轮次执行与安全边界。
- 查阅[配置参考](./configuration)中的全部配置项。
- 按照[运行环境与运维](./operations)处理部署与故障排查。