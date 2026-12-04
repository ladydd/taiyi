# Implementation Plan: taiyi-viz

- [x] 1. 浏览器安全子路径：`@taiyi/dojo/board`、`@taiyi/seats/prompts`
- [x] 2. 脚手架：apps/viz（Vite + React + TS），根 typecheck 与 vitest 纳入 apps/viz
- [x] 3. 纯逻辑：lib/events.ts、lib/yinView.ts 及单元测试（需求 3、6.1、7.3）
- [x] 4. 数据源与播放：lib/useRun.ts（录像、实时 SSE、游标、速度）（需求 4、6.3）
- [x] 5. 组件：TaijiStage（需求 1）、YinPanel / YangPanel（需求 2、3）、Timeline（需求 4）、AnswerCard 与 dual 对比（需求 5）
- [x] 6. 录像导出脚本与内置录像（需求 6.1、6.2）
- [x] 7. 构建与 GitHub Pages 部署（需求 6.4）：已部署到 gh-pages 分支（https://ladydd.github.io/taiyi/）。Actions 工作流需要 gh token 的 `workflow` 权限，暂未提交。
- [x] 8. 浏览器端到端测试：Playwright（`pnpm test:e2e`，25 项），覆盖所有录像、时间轴操作、证据跳转、阴的视角防泄漏、dual 对比、实时模式；为实时模式新增 `taiyi serve --demo`（脚本模型，无需 API key）。用故意破坏（还原溢出、让工具输出泄漏进阴的视角）验证测试确实会失败。
