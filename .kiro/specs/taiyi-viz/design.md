# Design: taiyi-viz

## 结构

```
apps/viz/
  index.html · vite.config.ts (base: './')
  public/recordings/  index.json + <id>.jsonl      ← 由 scripts/export-recordings.mjs 生成
  src/
    lib/events.ts     解析 JSONL（parseEvent）、事件分类、S 线方向、中英文名
    lib/yinView.ts    阴在第 n 个事件时能看到的全部文本；注入标记检测
    lib/useRun.ts     数据源（录像 / 实时 SSE）、游标、播放
    components/       TaijiStage · YinPanel · YangPanel · Timeline · AnswerCard · Header
    App.tsx · main.tsx · styles.css
  test/               纯逻辑的单元测试（vitest，node 环境）
```

## 关键决定

- **状态 = 投影**：`board = projectBoard(events.slice(0, cursor))`。时间轴只是改变 `cursor`，不维护别的状态。
- **阴的视角用后端同一个函数**：`renderBoardForYin` 是纯函数，从 `@taiyi/seats/prompts` 子路径导入（只依赖 protocol 的类型）。
- **浏览器安全的子路径**：`@taiyi/dojo` 新增导出 `./board`；`@taiyi/seats` 新增导出 `./prompts`。这两个文件不导入任何 Node 内置模块。
- **太极几何**：半径 R，圆心 (c, c)。阴（黑）= 左半圆 + 下方鱼头；阳（白）= 右半圆 + 上方鱼头。S 线：`M c,c-R A R/2 R/2 0 0 0 c,c A R/2 R/2 0 0 1 c,c+R`。手（白点）在 (c, c+R/2)，嘴（黑点）在 (c, c−R/2)。光点用 `getPointAtLength` 沿路径移动。
- **视觉**：深夜蓝底，阴为墨黑带紫色微光，阳为暖白；Kiroween 的南瓜橙只作为强调色（标题、验证闪光、时间轴游标）。
- **实时模式**：`POST /runs` 后用 `EventSource` 订阅；`EventSource` 断线自动重连并带上 `Last-Event-ID`，与服务端补发语义一致。
- **部署**：`.github/workflows/pages.yml` 在 push 到 main 时构建 `apps/viz` 并发布到 GitHub Pages。

## 录像导出

`apps/viz/scripts/export-recordings.mjs <id>:<标题>…`：读取 `.taiyi/runs/<id>/events.jsonl`，逐行 `parseEvent` 校验；把仓库绝对路径、用户目录替换成 `<workspace>`；如果任何一行匹配疑似 API key（`AIza…`、`AQ.…`、`sk-…`、`Bearer …`）就中止。
