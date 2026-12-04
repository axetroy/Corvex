---
"@axetroy/corvex": minor
---

默认启用 React Compiler：构建期自动插入 memo 化，进一步减少长会话的重复渲染；如遇异常可设 `CORVEX_REACT_COMPILER=0` 构建回退到手工 memo 版本。新增 `babel-plugin-react-compiler` 与 `oxc-transform-react` 构建期依赖（不进入运行时产物）。