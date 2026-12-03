---
inclusion: always
---

# Tech

## 环境
- 开发机：Windows，PowerShell。
- Git 装在 `C:\Program Files\Git\cmd`。当前会话的 PATH 里可能没有它，需要时先执行 `$env:Path = "C:\Program Files\Git\cmd;$env:Path"`。
- GitHub CLI（`gh`）已登录为 `ladydd`，git 的认证走 gh。
- Node.js 尚未安装。开始实现前要装 Node 22 LTS，用 corepack 启用 pnpm。

## 技术栈
- 语言：TypeScript，开启 `strict`，ESM。
- 运行时：Node 22 LTS。
- 包管理：pnpm workspaces，采用 monorepo，每层一个包。
- 校验：zod。所有来自 LLM 和外部输入的数据，进入系统前都要经过 zod 校验。
- 测试：Vitest，属性测试用 fast-check。
- HTTP：Hono，配合 `@hono/node-server` 和它的 SSE 流。
- 直接运行 TS：tsx。

## 常用命令（脚手架完成后生效）
- 安装依赖：`pnpm install`
- 类型检查：`pnpm -r typecheck`
- 测试：`pnpm test`（vitest run，单次执行，不进入 watch 模式）
- 启动服务：`pnpm --filter @taiyi/server dev`
- 命令行运行：`pnpm taiyi run "<prompt>"`

## 约定
- 密钥只能放在环境变量里。配置文件里只写环境变量的名字（`apiKeyEnv`），不写 key 本身。
- 阳运行子进程时，不继承父进程的环境变量。只传一个最小的 PATH，确保 API key 不会泄露给阳运行的代码。
- 子进程一律用 `spawn` 启动，设置 `shell: false`，参数用数组传入，并设置超时。
- 沙箱路径要做包含检查：先 `realpath`，再判断是否在根目录之下，同时防止 `..` 和符号链接逃逸。
- `@taiyi/gates` 禁止依赖 `@taiyi/llm`。"verify 不调 LLM"这条规则由依赖图来强制，不靠自觉。
