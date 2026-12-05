# @axetroy/corvex

## 1.1.0

### Minor Changes

- [`e2984c5`](https://github.com/axetroy/Corvex/commit/e2984c5658c36d2d3c6913fc96c9e191dccc809e) Thanks [@axetroy](https://github.com/axetroy)! - 管理中心新增「运行中会话」页：实时列出所有排队/执行中的对话（用户、项目、分支、请求摘要、状态与已运行时长），每 3 秒自动刷新；列表为空时明确提示可以安全重启应用。管理员专用 API `GET /api/ops/admin/active-conversations`。

- [`7badb90`](https://github.com/axetroy/Corvex/commit/7badb90747f6ee2a16ae9cc81fb6f0f6b9b3b769) Thanks [@axetroy](https://github.com/axetroy)! - 默认启用 React Compiler：构建期自动插入 memo 化，进一步减少长会话的重复渲染；如遇异常可设 `CORVEX_REACT_COMPILER=0` 构建回退到手工 memo 版本。新增 `babel-plugin-react-compiler` 与 `oxc-transform-react` 构建期依赖（不进入运行时产物）。

### Patch Changes

- [`6acb67b`](https://github.com/axetroy/Corvex/commit/6acb67b08816f2a3d17e3d4b56b4caace1a403fb) Thanks [@axetroy](https://github.com/axetroy)! - 补充 PolyForm Noncommercial 1.0.0 许可文件（LICENSE），与 package.json 的 license 字段一致。

- [`fd9c2c9`](https://github.com/axetroy/Corvex/commit/fd9c2c983466f68f34ff17f745ab30eba283f3ae) Thanks [@axetroy](https://github.com/axetroy)! - 15s 自动刷新改为条件触发：标签页不可见时跳过轮询；会话列表与上下文简讯在数据未变化时不再强制重渲染。

- [`55df061`](https://github.com/axetroy/Corvex/commit/55df061694413eac6890b4a4b20ae9ec77089ae3) Thanks [@axetroy](https://github.com/axetroy)! - 对话使用会话拥有者当前模型供应商保存的 API key，并移除旧模型运行时覆盖键。

- [`28e00f2`](https://github.com/axetroy/Corvex/commit/28e00f27a73d152833d3bec12168f5bf2ad7aef6) Thanks [@axetroy](https://github.com/axetroy)! - 优化长会话的前端渲染性能：助手 Markdown 改为 memo 组件（历史消息不再随流式刷新/轮询重复解析），派生的消息/气泡/轮次导航数组用 useMemo 缓存，子代理按轮次预分组，滚动处理用 requestAnimationFrame 节流以减少强制重排。

- [`e53e744`](https://github.com/axetroy/Corvex/commit/e53e7449693a52bf3626adfd1e7241860715a99a) Thanks [@axetroy](https://github.com/axetroy)! - 进一步优化长会话渲染：每条消息气泡加 CSS 隔离（contain: layout style paint），滚动时只重排视口内消息；侧栏会话列表项用 useMemo 缓存，避免 App 每 15s 刷新 tick 时重建全部列表项。

- [`9a26c67`](https://github.com/axetroy/Corvex/commit/9a26c67c5860596e8eb0d54c53a923975a4a4914) Thanks [@axetroy](https://github.com/axetroy)! - 对话页的 trace/stats/records 三个次级子标签改为懒加载，首屏不再下载它们依赖的 cytoscape/mermaid 链（约 430KB+），只在用户点开对应标签时按需加载。

- [`376b628`](https://github.com/axetroy/Corvex/commit/376b6287a7fb6556ed4975d8c55946046581f07f) Thanks [@axetroy](https://github.com/axetroy)! - Docker 镜像新增 `docker-cli` 包（Alpine `docker-cli`），使 sandbox 执行后端在容器内可直接通过 `docker run` 创建沙箱容器，无需宿主上额外安装 docker 客户端。

- [`f9c056b`](https://github.com/axetroy/Corvex/commit/f9c056b6ff6f084d63803370063914c992f0bcb2) Thanks [@axetroy](https://github.com/axetroy)! - DOMPurify 升级至 3.5.1，修补 SAFE_FOR_TEMPLATES 嵌套 form 绕过（GHSA-hrxw-jjj6-2g2j，high）与 IN_PLACE 相关漏洞，通过 pnpm-workspace.yaml override 统一 monaco-editor / @ant-design/x-markdown / mermaid 三条传递路径。

- [`12a7068`](https://github.com/axetroy/Corvex/commit/12a7068995be02b2b4ac7f55041266c712d47b73) Thanks [@axetroy](https://github.com/axetroy)! - 代码块高亮改为按需加载样式并缓存结果：首屏不再下载 highlight.js 全局主题，流式输出期间跳过重复高亮，正文落定后再着色。

- [`0db3ecd`](https://github.com/axetroy/Corvex/commit/0db3ecd42d6b2120c585a57476c240d4e7b45033) Thanks [@axetroy](https://github.com/axetroy)! - 将 2191 行的 `i18n.ts` 拆分为薄聚合 `i18n.ts`（43 行）加 `i18n.en.ts`（英文表）与 `i18n.zh.ts`（中文表），降低单文件认知负担，`Copy` / `CopyTextKey` / `en` / `zhCN` 导出契约与 54 处引用路径均不变。

- [`91fa60a`](https://github.com/axetroy/Corvex/commit/91fa60abac0c7e162733c1b79b729618aea93bf6) Thanks [@axetroy](https://github.com/axetroy)! - 没有可用模型 API key 时给出可操作的错误提示，提示在控制台「设置 → 模型」配置供应商并激活模型。

- [`f40cea4`](https://github.com/axetroy/Corvex/commit/f40cea4cc0d0999e96d227f7738db590bb5875fd) Thanks [@axetroy](https://github.com/axetroy)! - Monaco 控制台改为仅加载编辑器核心与 Monarch 基础语言，移除无用的 TS/JSON/CSS/HTML 语言服务 worker，按需打开 diff/代码视图的下载体积从约 11MB 降到约 3MB，构建产物总体积从约 19MB 降到约 9MB。

- [`9f1b1ef`](https://github.com/axetroy/Corvex/commit/9f1b1efbf70893d1c1e535dead3ab591eca9500d) Thanks [@axetroy](https://github.com/axetroy)! - 修复 Agent 提交后 Git 图谱与远端分支仍出现「Corvex conversation changes <会话 ID>」占位提交的问题：正式提交现在跳过占位存档链、以第一条真实提交为父，并在提交后采纳为会话 ref 与工作区 HEAD。

- [`f4b5e40`](https://github.com/axetroy/Corvex/commit/f4b5e40d3880688a051f3d9f9c84cd0274ec99f8) Thanks [@axetroy](https://github.com/axetroy)! - 会话现在优先使用当前生效模型（含用户个人供应商）的 Base URL 与模型名，不再回退到全局配置值，避免个人供应商的 key 连到全局端点。

- [`b97b537`](https://github.com/axetroy/Corvex/commit/b97b537a1bbabd53c22936986a94d707f5304b1f) Thanks [@axetroy](https://github.com/axetroy)! - 移除全局 `config.agent.baseUrl` / `config.agent.model` 及 `CORVEX_MODEL_BASE_URL` / `CORVEX_MODEL_NAME` / `CORVEX_MODEL_API_KEY` 环境变量兜底；模型连接参数（Base URL、模型名、API Key）现在只来自控制台模型目录中当前生效的供应商/模型，没有可用 API key 时给出可操作的错误提示。

- [`6f2ccb7`](https://github.com/axetroy/Corvex/commit/6f2ccb70658c5599dab498e6fa8f97a9b1b7f4ba) Thanks [@axetroy](https://github.com/axetroy)! - Agent 约定改为每次提交都必须附带一份 Changesets 变更集文件。

- [`f7db62c`](https://github.com/axetroy/Corvex/commit/f7db62ccc088b48270ee5b30f648e605efe76a63) Thanks [@axetroy](https://github.com/axetroy)! - 沙箱后端的 bind mount source 自动从容器内路径映射到宿主路径（读取 /proc/self/mountinfo 最长匹配挂载点）。此前把 /data/corvex/... 直接传给宿主 daemon，在 ./corvex-data:/data/corvex 或命名卷部署下宿主并无该路径，导致 "bind source path does not exist" 使 run_command 完全不可用。

- [`0540aab`](https://github.com/axetroy/Corvex/commit/0540aab2529abb3ef7f9bbb7b71da4bc2bba2718) Thanks [@axetroy](https://github.com/axetroy)! - 沙箱容器进程改为使用与 Corvex 相同的 uid/gid。此前固定沿用镜像的 node 用户（uid 1000），在 Corvex 以 root 运行的部署中，bind mount 进来的 worktree / exec-tmp / exec-cache 目录均为 root 拥有，沙箱连 /tmp 都无法读写，yarn install 报 EACCES: /tmp/.config/yarn。

- [`89babce`](https://github.com/axetroy/Corvex/commit/89babced6ea6477209e1fd11833d2004d6036d8e) Thanks [@axetroy](https://github.com/axetroy)! - 将 `store.ts`（3951 行）中 17 个无状态纯函数 helper（行解析、序列化、脱敏与限长）抽出到 `store/helpers.ts`，`AppStore` 类与其 58 处外部引用路径不变，store.ts 降到 3631 行。

- [`240cba4`](https://github.com/axetroy/Corvex/commit/240cba422361e3fdfba4dd3daa8bba1891798421) Thanks [@axetroy](https://github.com/axetroy)! - 流式输出时只重渲染正在生成的气泡，历史消息保持引用稳定，长对话的流式渲染不再触发整条转录重建。

- [`d3f718f`](https://github.com/axetroy/Corvex/commit/d3f718fdedd04fb9e98caa550a96863b3c5e2ae3) Thanks [@axetroy](https://github.com/axetroy)! - 上传图片统一编码为 JPEG（此前优先 WebP）。llama.cpp 等 OpenAI 兼容端点的 STB 解码器不支持 WebP，会把 base64 图片拒为 400 "Failed to load image or audio file"；JPEG 兼容性最好。同时把视觉测试失败文案改为准确提示：5xx + speculative batch 是 llama.cpp 投机解码与多模态冲突的已知问题，需在模型服务端关闭 --spec-type draft-*。

- [`882dde5`](https://github.com/axetroy/Corvex/commit/882dde5f4b84368e2f48506379a2fc07f992c9c9) Thanks [@axetroy](https://github.com/axetroy)! - 视觉模型测试加固：`max_tokens` 从 1 放宽到 32（避免视觉推理管线的 speculative batch 报错），请求超时从 15s 放宽到 60s；失败文案区分"连接失败"与"视觉测试失败"，并明确 5xx + decode/speculative-batch 错误是供应商推理管线问题而非模型不支持视觉。

- [`2537d89`](https://github.com/axetroy/Corvex/commit/2537d89ff2401058607f4d719db160c237ab9b9f) Thanks [@axetroy](https://github.com/axetroy)! - 模型测试支持视觉验证：「设置 → 模型」勾选视觉后点「测试模型」会额外发送一张 1×1 透明 PNG，上游拒绝图片输入时提示"视觉未通过"；提示文案同步更新为"勾选前建议先测试验证"。

- [`ac2b647`](https://github.com/axetroy/Corvex/commit/ac2b647298b39fcfacaf6f166dce50aec9f4fb48) Thanks [@axetroy](https://github.com/axetroy)! - 模型视觉测试改用 16x16 不透明彩色 PNG 作探测图。此前的 1x1 全透明 PNG 是退化输入，部分推理管线解码时会报 "decode() failed: failed to process speculative batch"，导致明确支持视觉的模型测试永远失败；同时移除没有证据的 max_tokens 根因断言与冗余字段。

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
