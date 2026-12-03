# @axetroy/corvex

## 1.0.4

### Patch Changes

- [`c10e150`](https://github.com/axetroy/Corvex/commit/c10e1502430d84cd88e9d554661089b1d7c96334) Thanks [@axetroy](https://github.com/axetroy)! - 使用内存凭证存储运行 Pi，避免只读容器访问默认凭证目录失败。

## 1.0.3

### Patch Changes

- [`fd38bc6`](https://github.com/axetroy/Corvex/commit/fd38bc6d9978d5446b56125ea823e7f746bd3a07) Thanks [@axetroy](https://github.com/axetroy)! - 修复畸形 Cookie（非法百分号编码）导致请求 500 的问题，解码失败按空值处理。

- [`0b316f3`](https://github.com/axetroy/Corvex/commit/0b316f3d7947d742d703b62fe6c222819cf2525d) Thanks [@axetroy](https://github.com/axetroy)! - 修复 cron 在「日」和「星期」同时受限时误用 AND 的问题，改为 vixie-cron 标准的 OR 语义。

- [`546c472`](https://github.com/axetroy/Corvex/commit/546c472ea57d74174b3eacf836b238fff4f3c370) Thanks [@axetroy](https://github.com/axetroy)! - 修复后台命令任务在进程刚退出时仍可能读到 null 退出码的残余竞态：poll 现在等待 close 处理器写回真实退出码后再读取状态。

- [`aaf3a83`](https://github.com/axetroy/Corvex/commit/aaf3a83646d8243ad23b906aaf97bb73836c2e2a) Thanks [@axetroy](https://github.com/axetroy)! - 执行存储现在会按保留期清理 `exec-cache`，后台命令 job 在通知/会话删除/保留期到期时删除文件，避免磁盘无限增长，并修复后台结果可能注入其它会话的问题。

- [`074791f`](https://github.com/axetroy/Corvex/commit/074791fdd3c3ab34e6f1080db24a6874cc588b3d) Thanks [@axetroy](https://github.com/axetroy)! - 缓存会话 tmp 目录大小（10 秒 TTL），避免每条命令前都递归遍历整棵 tmp 树。

- [`60db063`](https://github.com/axetroy/Corvex/commit/60db06310226ffbf4ffc993787c91646f1a62c13) Thanks [@axetroy](https://github.com/axetroy)! - fix(auth): 将 secureCookie 属性从布尔值更改为函数，以动态判断 Cookie 安全性

- [`eeef784`](https://github.com/axetroy/Corvex/commit/eeef78499c7840d3c5be40f5ae4fb005d5745c2f) Thanks [@axetroy](https://github.com/axetroy)! - 修复 hash 路由片段含非法百分号编码时白屏的问题，解码失败回退原文。

- [`a8adff7`](https://github.com/axetroy/Corvex/commit/a8adff7c5d2d49191febc4741d2aab3de58cff1e) Thanks [@axetroy](https://github.com/axetroy)! - 结算模型费用时记录实际费用（而非截断到预留量），避免实际超预留时低报成本。

- [`15ab321`](https://github.com/axetroy/Corvex/commit/15ab32135bc7fcceafa1bec94f3d5d239925e744) Thanks [@axetroy](https://github.com/axetroy)! - 读取审计状态迁移时跳过损坏记录并告警，不再让单条脏数据导致整条对话时间线渲染失败。

- [`ca6d702`](https://github.com/axetroy/Corvex/commit/ca6d702c14914eaa79ae725ed0c3adf9da4f2e2c) Thanks [@axetroy](https://github.com/axetroy)! - 优化 `getConversation`：用两个聚合 CTE 一次取回轨迹/步骤统计，去掉每条消息 5 个相关子查询，长会话打开更快。

- [`60da5f1`](https://github.com/axetroy/Corvex/commit/60da5f1e3bb58e617ab653597d2d6862681ae073) Thanks [@axetroy](https://github.com/axetroy)! - 修复 `.gitmodules` 含非法百分号编码时子模块解析抛错、拖垮整轮的问题，改为跳过该条目。

- [`accd16e`](https://github.com/axetroy/Corvex/commit/accd16e1d44c51f624a767401c03c5187d28032d) Thanks [@axetroy](https://github.com/axetroy)! - 控制台主题色改为运行时从 theme.css 的 CSS 变量读取，antd 的 colorPrimary 不再在 TS 里重复硬编码。

## 1.0.2

### Patch Changes

- [`9ae5afc`](https://github.com/axetroy/Corvex/commit/9ae5afc501022db497da61996985e5c288593670) Thanks [@axetroy](https://github.com/axetroy)! - 修复后台命令任务偶发返回 null 退出码的问题，poll 现在会等待子进程真实退出码写回后再读取状态。

- [`5f4f5f1`](https://github.com/axetroy/Corvex/commit/5f4f5f1f6225902bc28b734dd817abebb0002eca) Thanks [@axetroy](https://github.com/axetroy)! - 修补安全漏洞：修复技能归档 token 外泄与密钥同库问题，加固 Cookie、CSP 导出与 OAuth state 校验，并升级存在高危漏洞的传递依赖。

## 1.0.1

### Patch Changes

- [`3e90f58`](https://github.com/axetroy/Corvex/commit/3e90f588b9f096484077ade380822c6b3096bba8) Thanks [@axetroy](https://github.com/axetroy)! - bump

## 1.0.0

### Major Changes

- [`a634b27`](https://github.com/axetroy/Corvex/commit/a634b275ddaea411ddc1dd9ce2a794c2fb4c8f95) Thanks [@axetroy](https://github.com/axetroy)! - release

### Minor Changes

- [`1bdc0ba`](https://github.com/axetroy/Corvex/commit/1bdc0ba65e38c66403ee05d4eff6777de61e7338) Thanks [@axetroy](https://github.com/axetroy)! - bump

- [`86faca1`](https://github.com/axetroy/Corvex/commit/86faca19fcdcc8cc8446250811c2511f07414644) Thanks [@axetroy](https://github.com/axetroy)! - Initial public release of Corvex: zero-config server with default storage under `~/.corvex`, GitLab OAuth2 console, inline conversation runner, ACP context compression, and the ops console.
