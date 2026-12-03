# Implementation Plan: taiyi-core

任务按依赖顺序排列。每个任务完成时，`pnpm -r typecheck` 和 `pnpm test` 都必须通过。每个任务下标注了它覆盖的需求编号（对应 `requirements.md`）。

- [x] 0. 准备开发环境
  - 安装 Node 22 LTS（`winget install OpenJS.NodeJS.LTS`），然后用 `corepack enable` 启用 pnpm
  - 验证 `node -v`、`pnpm -v` 都能正常输出
  - 把实际安装的版本号写进 `.kiro/steering/tech.md`
  - _Requirements: 13.1_

- [x] 1. 搭建 monorepo 脚手架，加上分层检查
  - [x] 1.1 创建根目录的 `package.json`（private，加 `packageManager` 字段）、`pnpm-workspace.yaml`（`packages/*`、`apps/*`）、`tsconfig.base.json`（strict、ESM、`NodeNext`）、`vitest.config.ts`
    - 根目录脚本：`typecheck`、`test`（`vitest run`）、`taiyi`
    - _Requirements: 13.1_
  - [x] 1.2 为七个包分别创建 `package.json`、`tsconfig.json` 和 `src/index.ts` 空入口：protocol、llm、dojo、gates、seats、modes、server
    - 内部依赖严格按照 design 第 2 节的表格声明，使用 `workspace:*`
    - _Requirements: 13.1, 13.2_
  - [x] 1.3 编写 `scripts/check-layers.test.ts`
    - 读取每个包的 `package.json` 依赖，同时扫描 `src/**/*.ts` 里的 `@taiyi/*` import，与白名单比对
    - 额外断言：`@taiyi/gates` 的传递依赖闭包里不包含 `@taiyi/llm`
    - 加一个反例测试：伪造一个违规的依赖关系，确认检查确实会失败
    - _Requirements: 13.2, 13.3, 7.6（P8）_
  - [x] 1.4 新增 `taiyi.config.example.json`，确认 `.gitignore` 已经覆盖 `taiyi.config.json`、`.taiyi/`、`reference/`
    - _Requirements: 3.5_

- [x] 2. 实现 `@taiyi/protocol`
  - [x] 2.1 用 zod 定义事件信封和事件目录：`Seat`、`Actor`、`EventKind`，以及每种 kind 的 payload schema，汇总成一个以 `kind` 为判别字段的联合类型
    - _Requirements: 1.1, 1.2, 2.1_
  - [x] 2.2 定义 S 线消息：`TaskDispatch`、`TaskDelivery`、`TripwireReport`、`Dissent`、`Ruling`、`Abort`
    - 交付消息里的笔记三个字段都必须存在，取值为 `string | null`
    - _Requirements: 1.4, 1.5, 1.6_
  - [x] 2.3 定义 `Check` 联合类型（5 种检查加 `unverifiable`）、`Criterion`、`Fixture`、`Tripwire`
    - fixture 的路径和检查项里的路径都必须是相对路径，不能包含 `..` 段，在 schema 层面就拒绝
    - _Requirements: 7.1, 7.2_
  - [x] 2.4 定义 `AssessVerdict`、`VerifyReport`、`YinDecision`、`AnswerDraft`、`Answer`
    - `AnswerDraft` 使用 strip 模式，确保 status 这类字段会被丢弃
    - _Requirements: 5.2, 7.7, 9.1, 10.1, 10.3_
  - [x] 2.5 导出 `isSLine(kind)` 和 `SLINE_KINDS`，并编写 schema 的单元测试：合法样例能通过；非法样例被拒绝时，错误信息带有字段路径
    - _Requirements: 1.1, 1.3, 1.7_

- [x] 3. 实现 `@taiyi/dojo`
  - [x] 3.1 实现 `EventLog` 接口，以及 `MemoryEventLog`：`append(draft)` 先用 schema 校验，再分配 seq 和 ts；`read(from)`；`subscribe(from, handler)`，要求先补发历史、再接上实时事件，过程中不重复、不遗漏
    - _Requirements: 2.1, 2.2, 2.4, 1.3_
  - [x] 3.2 实现 `JsonlEventLog`：每次追加先写入 `events.jsonl` 并调用 `fsync`，成功后再通知订阅者。实现 `loadRun(dir)`，遇到无法解析的行或不连续的序号时，报告具体行号
    - _Requirements: 2.3, 2.5, 2.6_
  - [x] 3.3 实现 `reduceBoard` 和 `projectBoard`：纯函数，遇到 `yang.tool.result` 时只记录 seq，不读取它的内容
    - _Requirements: 8.1, 8.2_
  - [x] 3.4 属性测试 P1（重放一致）和 P2（序号连续，订阅不重复、不遗漏），使用 fast-check 生成合法的事件序列
    - _Requirements: 2.4, 2.5, 8.1_

- [x] 4. 实现 `@taiyi/llm`
  - [x] 4.1 定义 `ChatModel`、`ChatMessage`、`ToolDef`、`ToolCall` 这几个类型
    - _Requirements: 11.1_
  - [x] 4.2 实现 `scripted(script)`：按照 `seat:purpose` 依次返回预设的响应；预设响应用完后还有调用就抛错；记录每次收到的请求，供测试检查
    - _Requirements: 11.3_
  - [x] 4.3 实现 `openaiCompatible(opts)`：基于 `fetch` 调用 Chat Completions，支持 tools 和 tool_choice，透传 signal，遇到 429 和 5xx 时用指数退避重试，最多 2 次
    - 支持 `extraBody` 合并进请求体；assistant 消息上的私有字段（thought signature、`reasoning_content`）收进 `providerFields`，下一轮请求时原样回传
    - 工具参数的 schema 只用最小子集，去掉 `$schema`、`$ref`、`additionalProperties`
    - 单元测试里用一个本地 mock 的 fetch，覆盖正常响应、工具调用、私有字段的往返、重试和中止
    - _Requirements: 11.2_

- [x] 5. 实现 `@taiyi/gates`（验证之手）
  - [x] 5.1 实现验证副本：清空 `verifyDir`，把 workspace 递归复制过去，再用 fixture 覆盖同路径文件
    - _Requirements: 7.4_
  - [x] 5.2 实现执行器注册表，以及 `file_exists`、`file_matches`、`json_schema`（ajv）三个执行器
    - _Requirements: 7.1, 7.7_
  - [x] 5.3 实现 `Spawner` 抽象（最小环境、`shell: false`、超时、signal），以及 `command` 执行器（白名单校验、比较退出码、`actual` 里放退出码和输出末尾）
    - _Requirements: 7.1, 7.9_
  - [x] 5.4 实现 `function_cases` 执行器和 `harness.mjs`：用 `node --import tsx` 运行，参数通过 stdin 传入，结果通过 stdout 以 JSON 返回，比较使用 `isDeepStrictEqual`，超时或崩溃记为 `error`
    - _Requirements: 7.1, 7.8, 7.9_
  - [x] 5.5 实现 `verify()` 的汇总逻辑：`unverifiable` 直接透传，`error` 按不通过计算，计算 `passed` 字段。函数签名里不接收交付消息
    - _Requirements: 7.3, 7.5, 7.7_
  - [x] 5.6 测试：每个执行器各有通过和失败的样例；证明 fixture 覆盖能防止阳篡改测试文件；属性测试 P7（verify 结果确定）
    - _Requirements: 7.4, 7.8_

- [x] 6. 实现 `@taiyi/seats`
  - [x] 6.1 实现 `resolveInSandbox(root, p)`，并编写属性测试 P3（覆盖 `..`、绝对路径、符号链接、Windows 盘符和反斜杠）
    - _Requirements: 6.2_
  - [x] 6.2 实现阳位工具集：`list_dir`、`read_file`、`write_file`、`run_command`、`report_tripwire`、`deliver`。工具返回的错误要写成模型能读懂的样子；输出超长时截断，并附上证据 seq
    - 工具的实现通过注入的 `recordToolResult()` 拿到 seq，seats 包本身不依赖 dojo 包
    - _Requirements: 6.1, 6.3, 6.4, 6.5, 6.6_
  - [x] 6.3 实现结构化输出 `respond`：用 zod-to-json-schema 生成工具定义；校验失败时把错误反馈给模型，最多重试 2 次
    - _Requirements: 11.4_
  - [x] 6.4 编写六个用途的 prompt 模板（纯函数），以及 `renderBoardForYin(board)`：交付摘要标注为"阳的声称，未验证"，笔记按观察、推断、建议分类渲染
    - _Requirements: 8.3, 8.4_
  - [x] 6.5 实现组装表和 `invokeSeat(seat, purpose, input, deps)`：每次调用都是新的实例 ID 和全新的消息历史；`yang.execute` 运行工具循环，并在 `maxToolSteps` 或超时时停止
    - 通过回调发出 `seat.invoked`、`seat.disposed` 和工具相关事件
    - _Requirements: 3.2, 3.3, 3.4, 6.8, 6.9, 6.10_
  - [x] 6.6 实现 `buildSeatModels(config)`：根据座位配置构造 `ChatModel`，API key 从 `apiKeyEnv` 指定的环境变量读取；对两个座位不做任何强弱约束
    - _Requirements: 3.1_

- [x] 7. 实现 `@taiyi/modes`
  - [x] 7.1 定义 `Mode`、`Action`、`Budgets` 接口，并实现 `deriveClaims(draft, board)`
    - 属性测试 P4（结论状态只由 verify 结果决定）
    - _Requirements: 4.1, 10.2, 10.3_
  - [x] 7.2 实现 `dispatchExecute` 状态机（纯函数）：状态转移、每个状态允许的 S 线消息、异议轮数、重派和任务数的预算；在 REPLANNING 状态下，根据剩余预算收缩可选的决策
    - _Requirements: 4.3, 4.4, 4.5, 5.5, 9.4, 9.5_
  - [x] 7.3 实现重派任务下达的机械构造：`attempt + 1`，完成标准和 fixture 原样复制
    - 属性测试 P5
    - _Requirements: 9.2, 9.3_
  - [x] 7.4 实现 `Runner`：串行执行动作；检查消息是否合规，不合规时记 `dojo.violation` 并失败；任务下达时把 fixture 写入工作区；每次执行结束后自动 verify；保证终态事件只出现一次；用 run 级 `AbortController` 处理中止
    - _Requirements: 4.2, 4.5, 4.6, 5.1, 5.3, 6.7, 7.3, 12.3_
  - [x] 7.5 属性测试 P6：在预算之内随机注入事件，状态机都能在有限步内到达终态
    - _Requirements: 4.4_

- [x] 8. 端到端测试（使用脚本模型，不访问网络）
  - [x] 8.1 E2E-1 slugify：完整流程为规划 → 澄清 → 裁决 → 执行 → verify ❌ → 带教训重派 → verify ✅ → 回答。断言事件序列、最终的战况板和回答状态
    - 脚本放在 `packages/modes/test/fixtures/slugify.script.json`，同时作为离线演示的素材
    - _Requirements: 4.3, 5, 6, 7, 9, 10_
  - [x] 8.2 E2E-2 哨兵隔离：阳读到一个文件，里面有哨兵字符串和一句注入指令。断言脚本模型记录的所有 yin 请求里都不包含哨兵字符串
    - _Requirements: 8.3_
  - [x] 8.3 E2E-3 假成功被拦下；E2E-4 预算收敛，如实给出 ❌；E2E-5 中止
    - _Requirements: 7.5, 9.4, 10.4, 12.3_

- [x] 9. 实现 `@taiyi/server`
  - [x] 9.1 实现配置加载：zod strict 模式解析，拒绝 `apiKey`、`key`、`token` 这类字段；生成去掉密钥的配置快照，写入 `run.started` 事件
    - _Requirements: 3.5, 3.6_
  - [x] 9.2 实现 Hono 路由：`POST /runs`、`GET /runs`、`GET /runs/:id/events`（SSE，支持 `from` 和 `Last-Event-ID`）、`GET /runs/:id/board`、`POST /runs/:id/abort`；服务只监听 `127.0.0.1`，CORS 使用白名单
    - 测试覆盖：SSE 断线重连后补发的事件不重复、不遗漏
    - _Requirements: 12.1, 12.2, 12.3, 12.4_
  - [x] 9.3 实现 CLI：`taiyi run "<prompt>"`，打印时 S 线方向用 `═══▶` 和 `◀═══` 表示，两道门用 `[嘴]` 和 `[手]` 表示，回答用 ✅ ❌ ⚪ 标出状态；`taiyi replay <runId>`
    - _Requirements: 12.5, 12.6_

- [ ] 10. 收尾
  - [x] 10.1（Gemini 已完成，DeepSeek 待测）用真实模型配置跑一次冒烟测试：DeepSeek 和 Gemini 各当一次阴、各当一次阳，重点检查多轮工具调用和结构化输出是否正常，把发现的问题记录下来（不放进 CI）
  - [x] 10.2 编写 README：一句话定位、S 线和两道门的示意图、快速开始（包括离线演示：`provider: scripted`）、已知限制（没有容器隔离）、Kiro 使用说明（spec、steering）
    - README 里不能包含 `reference/` 下的任何原文
    - _Requirements: 黑客松约束_
