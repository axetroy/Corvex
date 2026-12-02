# @axetroy/corvex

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
