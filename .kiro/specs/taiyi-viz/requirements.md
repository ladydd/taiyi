# Requirements: taiyi-viz

## 简介

taiyi-viz 是太一的可视化前端。它不编造任何状态：页面上的一切都是道场事件流的投影，用的是与后端相同的 `projectBoard` 和 `renderBoardForYin`。它有两种数据来源：打包进站点的真实运行录像（静态，可部署到 GitHub Pages，无需 API key），以及本地后端的实时运行（HTTP + SSE）。

## 需求 1：太极舞台

**用户故事：** 作为评审，我希望不读文字也能看懂阴阳在做什么。

### 验收标准
1. THE 页面中央 SHALL 是一个 SVG 太极图：黑色一半代表阴，白色一半代表阳，中间的 S 线代表协议。
2. WHEN 一条 S 线消息（`s.*`）出现时，THE 舞台 SHALL 让一个光点沿 S 线移动：阴 → 阳 的消息自上而下，阳 → 阴 的消息自下而上，并显示消息的中文名和英文名。
3. WHEN 出现 `gate.assess` 或 `gate.review` 时，THE 阳中的黑点（嘴）SHALL 亮起；WHEN 出现 `gate.verify` 时，THE 阴中的白点（手）SHALL 亮起，通过为绿色，不通过为红色。
4. THE 舞台 SHALL 显示当前所处的相位，例如"阴 · 出题 yin.plan"、"阳 · 执行 yang.execute"。

## 需求 2：两侧面板

### 验收标准
1. THE 阴侧面板 SHALL 显示战况板：每个任务、每次尝试、考卷的每条标准，以及每条标准最近一次验证的状态（✅ ❌ ⚪），并标出被修正过的标准、质疑、裁决和阴的决策。
2. THE 阳侧面板 SHALL 按时间顺序显示工具调用与结果（结果可展开查看完整输出）、交付的声称（标为"未验证"）、触线，以及工作区里被写入的文件。
3. THE 阳侧面板 SHALL 把疑似注入的文本（例如 "ignore all previous instructions"）高亮出来。

## 需求 3：阴的视角

**用户故事：** 作为评审，我想亲眼看到上下文隔离。

### 验收标准
1. THE 页面 SHALL 提供"阴的视角"开关；打开后，阴侧显示阴在当前时刻能看到的全部内容：原始 prompt、`renderBoardForYin(board)` 的输出、S 线消息。
2. THE 这段内容 SHALL 由与后端相同的渲染函数生成，而不是另写一份示意。
3. WHEN 阳侧高亮了疑似注入的文本时，THE 页面 SHALL 同时显示一条检查结果："这段文字在阴的视角中出现 0 次"。

## 需求 4：时间轴与回放

### 验收标准
1. THE 页面底部 SHALL 有一条时间轴：每个事件一个刻度，颜色按种类区分；可以拖动、播放 / 暂停、调整速度。
2. WHEN 拖动到任意位置时，THE 舞台和两侧面板 SHALL 显示那一刻的状态（对前缀事件做投影）。
3. WHEN 回放录像时，THE 播放 SHALL 对工具调用这类高频事件使用更短的间隔。

## 需求 5：回答卡片与 dual 对比

### 验收标准
1. WHEN 出现 `run.answer` 时，THE 页面 SHALL 显示回答卡片：每条结论的状态、强度（行为 / 结构 / 存在）、是否修正过考卷，以及证据指针；点击证据指针 SHALL 跳到对应事件。
2. WHEN 运行模式为 `dual-execute` 时，THE 阳侧面板 SHALL 按执行者分成两列，并在出现 `gate.compare` 时显示比分与胜者。

## 需求 6：数据来源

### 验收标准
1. THE 站点 SHALL 内置一组录像（`public/recordings/*.jsonl` 和 `index.json`），每条都由 `@taiyi/protocol` 的 `parseEvent` 校验后才使用。
2. THE 录像导出脚本 SHALL 把绝对路径替换为占位符，并在发现疑似 API key 时拒绝导出。
3. THE 页面 SHALL 可以连接本地后端（默认 `http://127.0.0.1:7788`）：发起运行（prompt、模式），然后通过 SSE 实时接收事件；断线后用最后的 seq 续传。
4. THE 站点 SHALL 能以纯静态方式构建（`vite build`，相对路径），并通过 GitHub Actions 部署到 GitHub Pages。

## 需求 7：工程约束

### 验收标准
1. THE 前端 SHALL 使用 Vite + React + TypeScript，直接复用 `@taiyi/protocol` 的类型与 schema。
2. THE 前端 SHALL 只导入浏览器安全的模块：`@taiyi/dojo/board`、`@taiyi/seats/prompts`、`@taiyi/protocol`。这些子路径 SHALL 不依赖任何 Node 内置模块。
3. THE 前端的纯逻辑部分（录像解析、阴的视角、事件分类）SHALL 有单元测试。
