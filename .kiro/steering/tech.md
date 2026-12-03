---
inclusion: always
---

# Tech

## 环境
- 开发机：Windows，PowerShell。PowerShell 的执行策略会拦截 `npm.ps1` 和 `pnpm.ps1`，所以一律调用 `npm.cmd`、`pnpm.cmd`。
- 需要时把这些目录加进 PATH：`$env:Path = "C:\Program Files\nodejs;$env:APPDATA\npm;C:\Program Files\Git\cmd;$env:Path"`。
- 已安装的版本：Node 26.14.0（LTS）、npm 11.21.3、pnpm 12.26.0（用 npm 全局安装，因为 Node 25 起不再自带 corepack）、Git 2.56.1。
- GitHub CLI（`gh`）已登录为 `ladydd`，git 的认证走 gh。

## 技术栈（实际使用的版本）
- TypeScript 7.0.2，开启 `strict` 和 `noUncheckedIndexedAccess`，ESM，`moduleResolution: Bundler`。各包直接导出 `src/index.ts`，不需要构建步骤，运行时用 tsx。
- zod 4.6.7。JSON Schema 用 zod 自带的 `z.toJSONSchema` 生成，不用 zod-to-json-schema。
- Vitest 5.1.2 + fast-check 4.11.0。
- Hono 4.13 + `@hono/node-server` 2.1，SSE 用 `hono/streaming`。
- ajv 8.20，用于 `json_schema` 检查。
- tsx 4.23，`function_cases` 的 harness 用 `node --import tsx` 来导入 .ts 模块。
- pnpm 12 默认会拦截依赖的构建脚本。esbuild 已经在 `pnpm-workspace.yaml` 的 `allowBuilds` 里放行。

## 常用命令（在仓库根目录执行）
- `pnpm.cmd install`
- `pnpm.cmd typecheck`：在根目录对所有包执行一次 tsc。
- `pnpm.cmd test`：执行 vitest run，单次运行，不进 watch 模式。
- `pnpm.cmd demo`：离线演示，使用脚本模型，不需要 API key。
- `pnpm.cmd taiyi run "<prompt>"`、`pnpm.cmd taiyi replay <runId>`、`pnpm.cmd serve`。

## 约定
- commit message 只用英文（ASCII）。这台机器上的 PowerShell 会把中文按错误的编码传给 git，导致乱码。
- 密钥只放在环境变量里。配置文件里只写环境变量的名字（`apiKeyEnv`）。凡是看起来像密钥的字段，一律拒绝加载。
- 子进程一律用 `spawn` 启动，`shell: false`，参数用数组，设置超时，只给最小环境（不含任何 API key）。`node` 固定解析为当前的 `process.execPath`。
- 沙箱路径要做包含检查：先 `realpath`，再做前缀判断（Windows 上不区分大小写）。拒绝 `..`、绝对路径、盘符、UNC 路径和符号链接逃逸。
- `@taiyi/gates` 禁止依赖 `@taiyi/llm`，这一点由 `scripts/check-layers.test.ts` 强制检查。
- 测试可以使用 devDependencies。比如 modes 的 E2E 测试会用到 `@taiyi/llm` 的脚本模型，但 `src/` 里的代码不行。
