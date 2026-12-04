# Implementation Plan: taiyi-viz

- [x] 1. 浏览器安全子路径：`@taiyi/dojo/board`、`@taiyi/seats/prompts`
- [x] 2. 脚手架：apps/viz（Vite + React + TS），根 typecheck 与 vitest 纳入 apps/viz
- [x] 3. 纯逻辑：lib/events.ts、lib/yinView.ts 及单元测试（需求 3、6.1、7.3）
- [x] 4. 数据源与播放：lib/useRun.ts（录像、实时 SSE、游标、速度）（需求 4、6.3）
- [x] 5. 组件：TaijiStage（需求 1）、YinPanel / YangPanel（需求 2、3）、Timeline（需求 4）、AnswerCard 与 dual 对比（需求 5）
- [x] 6. 录像导出脚本与内置录像（需求 6.1、6.2）
- [x] 7. 构建与 GitHub Pages 部署（需求 6.4）：已部署到 gh-pages 分支（https://ladydd.github.io/taiyi/）。Actions 工作流需要 gh token 的 `workflow` 权限，暂未提交。
- [x] 9. 故事模式（默认视图）：`lib/story.ts` 把事件流折叠成十几个"回合"（纯函数，单元测试覆盖全部录像）；S 线居中、阴左阳右、嘴和手各占一栏，过线的消息画成箭头并落在对应的门上；交付时并排给出"自己打分的 agent 会怎么说"，验证时给出"现实"；注入攻击画成停在 S 线上并给出阴视角里的出现次数。← → 逐步、空格播放、`?step=n` 深链。原来的三栏界面保留为"原始事件"。
- [x] 8. 浏览器端到端测试：Playwright（`pnpm test:e2e`，25 项），覆盖所有录像、时间轴操作、证据跳转、阴的视角防泄漏、dual 对比、实时模式；为实时模式新增 `taiyi serve --demo`（脚本模型，无需 API key）。用故意破坏（还原溢出、让工具输出泄漏进阴的视角）验证测试确实会失败。
