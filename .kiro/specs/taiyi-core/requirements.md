# Requirements: taiyi-core

## 简介

taiyi-core 是 Taiyi 的后端核心。它对外提供一个接口，叫"一次太极调用"：进去一个 prompt，出来一个回答，同时持续产生一条可订阅的事件流。对内，阴、阳两个座位隔着 S 线协作。每条跨越 S 线的消息，都要经过接收方那一侧的门：请求要过 `assess`，声称要过 `verify`。道场负责传递消息、执行规则，并把所有事件追加写入日志落盘。

第一版只实现一种模式："派活-执行"（dispatch-execute）。也就是阴派活、阳执行、阴验收，失败了阴可以重派。

## 术语

| 术语 | 标识符 | 含义 |
|---|---|---|
| 运行 | Run | 一次太极调用的完整生命周期 |
| 道场 | Dojo | 无智能的运行时。负责传递消息、执行模式规则、追加写入事件 |
| 事件 | Event | 道场日志里的一条记录。所有事件都会落盘 |
| S 线消息 | S-line message | 跨越阴阳边界的协议消息，是事件的一个子集 |
| 座位 | Seat | `yin` 或 `yang`。每个座位有一套配置：模型、prompt 模板、工具集 |
| 座位实例 | Seat instance | 某一次调用时现场组装出来的 agent，用完就丢 |
| 用途 | Purpose | 一次座位调用要做的事，比如 `yin.plan`、`yang.execute` |
| 模式 | Mode | 一种阴阳组合方式。本质是一个纯状态机，规定谁在什么时候发什么消息 |
| 检查项 | Check | 检查菜单里的一项确定性检查 |
| 完成标准 | Criterion | 一条标准，绑定一个检查项，或者明确声明为"无法验证" |
| Fixture | Fixture | 写在任务消息里的考题文件（路径 + 内容），由阴提供 |
| 证据 | Evidence | 道场记录下来的现实，用事件序号（seq）来指向 |
| 战况板 | Battle board | 从事件流投影出来的局面状态，是阴唯一能看到的局面 |

---

## 需求 1：S 线协议

**用户故事：** 作为底座的开发者，我希望阴阳之间只能通过一组有类型、经过校验的协议消息来交流，这样 S 线就是唯一的边界，也是 context 防火墙。

### 验收标准
1. THE 系统 SHALL 定义且仅定义下面这些 S 线消息种类：任务下达（`s.task.dispatch`）、交付（`s.task.delivery`）、触线回报（`s.tripwire`）、异议 / 澄清（`s.dissent`）、裁决（`s.ruling`）、中止（`s.abort`）。
2. THE 系统 SHALL 为每一种消息种类提供 zod schema，同时导出由它推导出来的 TypeScript 类型。
3. WHEN 任何消息被追加进日志之前，THE 道场 SHALL 用对应的 schema 校验它的 payload。校验不通过时拒绝追加，并抛出带有字段路径的错误。
4. THE 任务下达消息 SHALL 包含：`taskId`、`attempt`、目标、约束列表、完成标准列表、fixture 列表、叮嘱列表、警戒线列表、预算，以及可选的失败教训。
5. THE 交付消息 SHALL 包含：`taskId`、`attempt`、结果摘要、产物路径列表、证据指针列表（事件序号）、战场笔记（`observation` / `inference` / `suggestion` 三个字段都必须存在，取值可以为 `null`）。
6. WHEN 阳生成交付时，THE 系统 SHALL 接受三个笔记字段全部为 `null` 的交付，不能强制要求填写内容。
7. THE 协议包 SHALL 除 zod 以外不依赖任何包。

## 需求 2：道场事件日志

**用户故事：** 作为底座的开发者，我希望系统里发生的每一件事都按顺序追加写入日志，这样系统的真身就是这条事件流，可以回放、审计，也可以拿来做评估。

### 验收标准
1. THE 道场 SHALL 给每一个事件分配一个从 1 开始、连续递增的序号 `seq`，以及 `runId`、`ts`（ISO 8601）、`kind`、`actor`、`payload`，可选的 `taskId` 和 `causedBy`。
2. THE 事件日志 SHALL 是追加式的。系统 SHALL 不提供任何修改或删除已有事件的接口。
3. WHEN 一个事件被追加时，THE 道场 SHALL 先把它以一行 JSON 的形式写入 `.taiyi/runs/<runId>/events.jsonl`，写入成功后再通知订阅者。
4. WHEN 订阅者带着起始序号 `from` 订阅时，THE 道场 SHALL 先按顺序补发 `seq ≥ from` 的历史事件，然后无缝衔接实时事件，过程中不重复、不遗漏。
5. WHEN 从一个已有的 `events.jsonl` 加载运行时，THE 道场 SHALL 重建出和实时运行时完全一致的投影（战况板）。
6. IF 日志文件里某一行无法解析，或者序号不连续，THEN THE 道场 SHALL 拒绝加载，并报告出问题的行号。

## 需求 3：座位与相位组装

**用户故事：** 作为使用者，我希望阴、阳各自就是一套可以自由配置的座位，系统不预设强弱，每次调用都现场组装、用完就丢，这样我可以随意搭配模型，也不会有上下文残留。

### 验收标准
1. THE 系统 SHALL 允许用户为 `yin` 和 `yang` 分别配置 provider、模型名、`baseUrl`、`apiKeyEnv`（环境变量的名字）以及采样参数。配置 SHALL 不对两个座位的模型做任何强弱约束，两个座位使用同一个模型也合法。
2. WHEN 道场发起一次座位调用时，THE 系统 SHALL 按"座位 × 用途"组装出三样东西：system prompt、可用工具集、模型。组装规则由一张静态组装表定义。
3. THE 每一次座位调用 SHALL 使用一个新的座位实例和一份全新的消息历史，不复用任何上一次调用的上下文。
4. WHEN 一次座位调用开始和结束时，THE 道场 SHALL 分别追加 `seat.invoked` 和 `seat.disposed` 事件，内容包括座位、用途、模型名、实例 ID，结束时还要包含 token 用量。
5. THE 配置文件 SHALL 不包含 API key 本身。IF 配置里出现疑似 key 的字段（比如 `apiKey`），THEN THE 系统 SHALL 拒绝启动，并提示改用 `apiKeyEnv`。
6. THE 写入日志的配置快照 SHALL 不包含任何密钥的值。

## 需求 4：模式与"派活-执行"流程

**用户故事：** 作为底座的开发者，我希望阴阳的组合方式是一个可以替换的纯状态机，第一版实现"派活-执行"，这样以后加新模式时不用改核心。

### 验收标准
1. THE 系统 SHALL 定义 `Mode` 接口：给定当前模式状态和一个新事件，返回新的状态和下一步动作（调用某个座位做某个用途、执行 verify、生成回答、结束）。这个函数 SHALL 是纯函数，不进行任何 I/O。
2. THE 道场 SHALL 是唯一执行模式动作的地方。模式本身 SHALL 不调用模型、工具或文件系统。
3. THE "派活-执行"模式 SHALL 按下面的顺序推进：阴规划（`yin.plan`）→ 阳评估（`yang.assess`）→ 如有异议，阴裁决（`yin.rule`），在轮数允许时回到评估 → 阳执行（`yang.execute`）→ verify → 阴重新规划（`yin.replan`）→ 根据阴的决策，进入重派、派发新任务、或者生成回答（`yin.answer`）。
4. THE 模式 SHALL 声明预算：异议轮数上限、每个任务的重派上限、任务总数上限、每次执行的工具步数上限、每次座位调用的超时时间。WHEN 某个预算耗尽时，THE 道场 SHALL 按照模式定义的方式收敛（见需求 5、6、9），不能无限循环。
5. THE 模式 SHALL 声明每个状态下允许出现的 S 线消息种类。IF 某个状态下出现了不被允许的消息，THEN THE 道场 SHALL 拒绝这条消息，追加一条 `dojo.violation` 事件，并让这次运行以失败结束。
6. WHEN 运行结束时，THE 道场 SHALL 追加且只追加一条终态事件：`run.finished`、`run.failed` 或 `run.aborted` 之一。

## 需求 5：异议之权（`assess`，阳中之阴）

**用户故事：** 作为使用者，我希望阳在动手之前可以先对任务提出质疑或要求澄清，但不能改变目标，这样阳不只是一个只会执行的工具，也不会变成第二个指挥官。

### 验收标准
1. WHEN 阳收到一条任务下达时，THE 道场 SHALL 先发起 `yang.assess` 调用，再进入执行阶段。这次调用 SHALL 不提供任何工具。
2. THE `yang.assess` SHALL 输出 `accept`、`dissent` 或 `clarify` 三者之一，输出 `dissent` 或 `clarify` 时必须附带理由。道场 SHALL 把结果记为 `gate.assess` 事件。
3. WHEN 结果是 `dissent` 或 `clarify` 时，THE 道场 SHALL 发出一条 `s.dissent` 消息，并发起 `yin.rule` 调用，由阴输出一条 `s.ruling`。
4. THE 裁决 SHALL 是终局。裁决 SHALL 不能修改任务的目标和完成标准，只能补充说明。
5. WHILE 异议轮数还没有用完时，THE 道场 SHALL 在裁决之后重新发起 `yang.assess`。WHEN 异议轮数用完时，THE 道场 SHALL 在裁决之后直接进入 `yang.execute`。
6. THE 阳在执行时 SHALL 能看到这次任务下达本身，以及之后的全部裁决。

## 需求 6：阳的执行、工具集与沙箱

**用户故事：** 作为使用者，我希望阳在一个隔离的工作区里，用功能明确的工具干活，每次工具调用都由道场记录成证据，这样阳的现场是真实的，也可以审计。

### 验收标准
1. THE 阳位工具集 SHALL 只包含下面这些工具：`list_dir`、`read_file`、`write_file`、`run_command`、`report_tripwire`、`deliver`。
2. THE 所有文件类工具 SHALL 只能访问 `.taiyi/runs/<runId>/workspace/`。IF 解析后的真实路径（经过 realpath，包括符号链接）不在这个目录之下，THEN THE 工具 SHALL 拒绝执行，并返回一个模型能读懂的错误。
3. THE `run_command` SHALL 只允许执行配置白名单里的可执行文件，用 `spawn` 启动，设置 `shell: false`，参数用数组传入，有超时限制，并且只传入一个最小环境（不包含任何 API key）。
4. WHEN 一次工具调用完成时，THE 道场 SHALL 追加 `yang.tool.call` 和 `yang.tool.result` 事件，`yang.tool.result` 里保存完整的原始输出，它的序号就是证据指针。
5. WHEN 工具输出超过配置的长度上限时，THE 系统 SHALL 只把截断后的内容返回给阳，同时附上一句说明，告诉阳完整输出存在哪个证据序号里。
6. THE 工具返回的错误 SHALL 写成模型读了就知道下一步怎么办的样子（比如"文件不存在，当前目录有这些文件：…"），不能直接返回堆栈。
7. WHEN 任务下达时，THE 道场 SHALL 把任务里的 fixture 写入阳的工作区，方便阳阅读。
8. WHEN 阳调用 `report_tripwire` 时，THE 道场 SHALL 发出 `s.tripwire` 消息，立即结束这次执行，并转入 `yin.replan`。
9. WHEN 阳调用 `deliver` 时，THE 道场 SHALL 发出 `s.task.delivery` 消息，结束这次执行，并转入 verify。
10. IF 工具步数或超时预算耗尽，阳却还没有交付，THEN THE 道场 SHALL 追加 `yang.exhausted` 事件，然后照常转入 verify。现实本身会说明做到了哪一步。

## 需求 7：验证之手（`verify`，阴中之阳）

**用户故事：** 作为使用者，我希望"做没做成"由确定性的检查来判断，不读阳的汇报，也不让任何 LLM 当裁判，这样回答的可信度来自机制，不来自某一方的说法。

### 验收标准
1. THE 检查菜单第一版 SHALL 包含：`file_exists`、`file_matches`（正则）、`json_schema`、`command`（白名单命令，比较退出码）、`function_cases`（调用工作区模块导出的函数，把返回值与期望值做深度比较）。
2. THE 完成标准 SHALL 要么绑定一个检查项，要么声明为 `unverifiable` 并附上原因。阴 SHALL 不能使用菜单之外的检查。
3. WHEN 一次执行结束时（交付或者预算耗尽），THE 道场 SHALL 自动执行 verify。是否验证不由任何座位决定。
4. THE verify SHALL 在一份验证副本上执行：先把阳的工作区复制到 `.taiyi/runs/<runId>/verify/<taskId>-<attempt>/`，然后用任务消息里的 fixture 覆盖同路径的文件，最后逐条执行检查。
5. THE verify SHALL 不读取交付消息里的文字内容。
6. THE `@taiyi/gates` 包 SHALL 不依赖 `@taiyi/llm`，也不依赖任何模型 SDK。这一点由分层检查测试强制。
7. THE verify 报告 SHALL 对每条标准给出状态 `pass`、`fail`、`unverifiable` 或 `error`，以及期望值、实际值和说明。`error` 按不通过计算。报告记为 `gate.verify` 事件。
8. WHEN 用同一份工作区内容和同一组检查执行 verify 时，THE 结果 SHALL 相同（`command` 和 `function_cases` 超时的情况除外，超时一律记为 `error`）。
9. THE `command` 和 `function_cases` 检查 SHALL 在独立的子进程中运行，有超时限制，并且只使用最小环境。

## 需求 8：战况板与阴的上下文隔离

**用户故事：** 作为使用者，我希望阴只能看到精简后的局面，永远看不到阳的原始现场，这样阴的上下文是干净的，也不会被阳读到的恶意内容影响。

### 验收标准
1. THE 战况板 SHALL 是事件流的纯投影：同一段事件序列，投影结果总是相同的。
2. THE 战况板 SHALL 为每个任务记录：目标、完成标准、每次尝试的结局（已交付 / 预算耗尽 / 触线 / 中止）、verify 报告的摘要、阳交付的摘要（标注为"阳的声称，未验证"）、笔记中的观察，以及证据指针。
3. WHEN 渲染阴的输入时，THE 系统 SHALL 只使用原始 prompt、战况板、检查菜单和协议消息。THE 系统 SHALL 不把任何 `yang.tool.result` 的内容放进阴的输入。
4. THE 笔记里的推断和建议 SHALL 按信度分类后，再渲染进阴的输入：观察作为事实，推断标为存疑，建议标为仅供参考。

## 需求 9：重新规划与重派

**用户故事：** 作为使用者，我希望阴根据最新的验证结果决定下一步，失败时换一个新的阳实例、带上教训重派，而且标准不能改，这样失败只影响局部，考卷也不会被改。

### 验收标准
1. THE `yin.replan` SHALL 输出下面四种决策之一：`finish`、`redispatch`（附失败教训）、`dispatch`（派发一个新任务，带新的标准）、`abandon`（附原因）。
2. WHEN 决策是 `redispatch` 时，THE 道场 SHALL 生成一条新的任务下达：`attempt` 加 1，完成标准和 fixture 原样复制，阴只能修改教训、叮嘱和警戒线。
3. THE 重派 SHALL 使用一个新的阳实例。上一个实例的上下文 SHALL 不带入新实例。
4. IF 重派次数已经达到上限，THEN THE 道场 SHALL 不再接受 `redispatch` 决策，而是要求阴在 `finish`、`dispatch`、`abandon` 中选择。
5. IF 任务总数已经达到上限，THEN THE 道场 SHALL 不再接受 `dispatch` 决策。

## 需求 10：可信的最终回答

**用户故事：** 作为使用者，我希望最终回答里每一条结论都带着由机制判定的状态和证据指针，这样我一眼就能看出哪些有把握、哪些没有。

### 验收标准
1. THE `yin.answer` SHALL 输出回答正文，以及结论列表。每条结论包含文字和它所依据的完成标准 ID。
2. THE 每条结论的状态 SHALL 由道场根据最新的 verify 报告推导，规则是：引用的标准全部 `pass` 时为 ✅ 已验证；任意一条 `fail` 或 `error` 时为 ❌ 未通过；没有引用任何标准，或者引用的标准全部是 `unverifiable` 时为 ⚪ 未验证。
3. THE 阴 SHALL 不能在输出中自行设定结论的状态。IF 阴的输出里包含状态字段，THEN THE 系统 SHALL 忽略它。
4. WHEN 运行因为预算耗尽或 `abandon` 结束时，THE 回答 SHALL 如实反映没有通过的项，不能把失败描述成成功。
5. THE 回答 SHALL 记为 `run.answer` 事件，事件里包含每条结论的状态和证据指针。

## 需求 11：模型适配层

**用户故事：** 作为使用者，我希望接任何 OpenAI 兼容的模型都可以，同时有一个确定性的脚本模型用于离线演示和测试。

### 验收标准
1. THE `@taiyi/llm` SHALL 定义 `ChatModel` 接口：输入消息列表、可选的工具定义、`AbortSignal`，输出 assistant 消息、工具调用和用量。
2. THE 系统 SHALL 提供一个 OpenAI 兼容的 Chat Completions 适配器，用原生 `fetch` 实现，`baseUrl` 和模型名都可以配置。
3. THE 系统 SHALL 提供一个脚本模型：它按照"座位 × 用途 × 第几次调用"返回预先写好的响应，完全确定，不访问网络。
4. WHEN 座位要求结构化输出时，THE 系统 SHALL 先用 zod 校验模型的输出。校验失败时，把错误信息反馈给模型重试，最多重试 2 次。仍然失败时，追加 `seat.output_invalid` 事件，并让这次运行以失败结束。
5. THE `@taiyi/llm` SHALL 不依赖任何其他 `@taiyi/*` 包。

## 需求 12：服务接口与中止

**用户故事：** 作为前端可视化和命令行的开发者，我希望能通过 HTTP 发起运行、订阅事件流、查看战况板、中止运行。

### 验收标准
1. THE 服务 SHALL 提供：`POST /runs`（发起运行，返回 `runId`）、`GET /runs`（列出运行）、`GET /runs/:id/events?from=<seq>`（SSE 事件流）、`GET /runs/:id/board`（当前的战况板）、`POST /runs/:id/abort`（中止运行）。
2. THE SSE 流 SHALL 满足需求 2.4 的补发语义，并把每个事件的 `seq` 作为 SSE 的 `id`，以支持断线重连。
3. WHEN 收到中止请求时，THE 道场 SHALL 发出 `s.abort` 消息，通过 `AbortSignal` 取消正在进行的模型调用和子进程，然后以 `run.aborted` 结束这次运行。
4. THE 服务 SHALL 默认只监听 `127.0.0.1`。
5. THE 系统 SHALL 提供 CLI 命令 `taiyi run "<prompt>"`，在终端里逐条打印事件，最后打印带状态的回答。
6. THE 系统 SHALL 提供 CLI 命令 `taiyi replay <runId>`，从日志文件重放并打印事件和战况板。

## 需求 13：分层约束

**用户故事：** 作为底座的开发者，我希望分层由构建和测试来强制，而不是靠约定。

### 验收标准
1. THE 仓库 SHALL 是 pnpm monorepo，包含这些包：`@taiyi/protocol`、`@taiyi/llm`、`@taiyi/dojo`、`@taiyi/gates`、`@taiyi/seats`、`@taiyi/modes`、`@taiyi/server`。
2. THE 允许的内部依赖 SHALL 是：`dojo → protocol`；`gates → protocol`；`seats → protocol, llm`；`modes → protocol, dojo, gates, seats`；`server → protocol, dojo, modes, seats`。除此之外的内部依赖一律禁止。
3. THE 仓库 SHALL 包含一个分层检查测试，读取每个包的 `package.json`，以及源码里的 import 语句。WHEN 出现不允许的依赖时，测试 SHALL 失败。

---

# 第二轮：补全 S 线

## 需求 14：考卷质疑（阳对考题的申诉）

**用户故事：** 作为使用者，我希望阴把考题出错时，阳能拿出理由申诉，由阴裁决是否修正，这样正确的实现不会被错误的考卷判失败，同时考生依然改不了卷。

### 验收标准
1. THE 协议 SHALL 新增两种 S 线消息：考卷质疑（`s.challenge`，阳 → 阴）和考卷裁定（`s.amend`，阴 → 阳）。
2. WHEN 一次 verify 结果为不通过，且存在 `fail` 状态的标准，且该任务的质疑次数未达上限（`maxChallenges`，默认 1）时，THE 道场 SHALL 发起一次 `yang.review` 调用。这次调用 SHALL 只看到任务下达、裁决和 verify 报告，不提供任何工具。
3. THE `yang.review` SHALL 输出 `accept`（承认失败）或 `challenge`（指出某一条标准有误，附理由，可选地指出用例序号和建议的期望值）。结果记为 `gate.review` 事件；质疑时另发一条 `s.challenge`。
4. WHEN 收到 `s.challenge` 时，THE 道场 SHALL 发起 `yin.adjudicate`，由阴输出 `s.amend`：维持原判，或者给出一条修正后的标准。
5. THE 修正后的标准 SHALL 与被质疑的标准 ID 相同、检查类型相同；只能修正被质疑且状态为 `fail` 的那一条。这些约束由代码机械地校验。
6. WHEN 质疑成立时，THE 道场 SHALL 用修正后的考卷对同一次尝试重新 verify，不重新执行。WHEN 质疑被驳回时，THE 道场 SHALL 进入 `yin.replan`。
7. THE 修正 SHALL 对之后的所有重派生效；回答中依据被修正标准的结论 SHALL 带上 `amended: true`。

## 需求 15：考卷体检与验证强度

**用户故事：** 作为使用者，我希望"✅ 已验证"的分量是可见的，而且一张明显太松或者能被考生操纵的考卷在派发前就被打回。

### 验收标准
1. THE `@taiyi/gates` SHALL 提供确定性的 `lintExam(task)`，不调用 LLM，返回错误和警告。
2. THE 体检 SHALL 至少包含以下错误规则：没有任何可验证的标准；产出代码文件（`.ts`/`.js`/`.mjs`/`.cjs`）的任务只有存在性或结构性检查、没有行为检查（`function_cases` 或 `command`）；`command` 检查运行的脚本文件不在 fixture 里（这意味着考生能写自己的考卷）。
3. THE 体检 SHALL 至少包含以下警告规则：`function_cases` 的用例少于 2 个。
4. WHEN 阴在 `yin.plan` 或 `dispatch` 决策中给出的考卷有体检错误时，THE 系统 SHALL 把错误反馈给阴重出（计入结构化输出的重试次数）。警告随任务记为 `gate.lint` 事件。
5. THE 每个标准 SHALL 有确定的验证强度：`behavioral`（`function_cases`、`command`）、`structural`（`json_schema`、`file_matches`）、`existence`（`file_exists`）、`none`（`unverifiable`）。
6. THE 回答中每条结论 SHALL 带有 `strength`，取它所依据的、已通过的标准中最强的一级；没有通过的标准时为 `none`。

## 需求 16：第二种模式：两边都执行，按验证结果对比（dual-execute）

**用户故事：** 作为使用者，我希望能让阴、阳两个座位用各自的模型做同一道题，由验证之手客观比较，而不是让两个模型互相说服。

### 验收标准
1. THE 系统 SHALL 提供模式 `dual-execute`：阴出一张考卷，然后阳、阴两个座位依次各自执行同一张考卷（任务 `T1-yang`、`T1-yin`），各自有独立的工作区和新的座位实例。
2. THE 两道门 SHALL 照常生效：每个执行者在执行前都过 `assess`（`yang.assess` / `yin.assess`），每次交付都过 verify。
3. THE `TaskDispatch` SHALL 带有 `executor` 字段，标明由哪个座位执行；工作区按执行者区分。
4. WHEN 两条线都完成验证后，THE 道场 SHALL 确定性地比较两者，记为 `gate.compare` 事件：先比通过的标准数；相同则比工具调用次数（少者胜）；仍相同则为平局。
5. THE 回答中未限定任务的标准 ID SHALL 解析到胜者的任务；平局时解析到最后一个任务。
6. THE 配置与 CLI SHALL 允许选择模式（`mode.id` 或 `--mode dual`），HTTP `POST /runs` SHALL 接受可选的 `mode` 字段。

## 需求 17：用户输入文件

**用户故事：** 作为使用者，我希望能把要处理的文件和 prompt 一起交给系统；这些文件是数据，也可能藏着恶意内容，所以只能进执行者的工作区，不能进阴的上下文。

### 验收标准
1. THE `POST /runs` SHALL 接受可选的 `inputs: [{ path, content }]`（最多 20 个，合计不超过 2 MB，路径为相对路径且不重复）；CLI SHALL 支持可重复的 `--input <file|dir>`。
2. THE 输入文件 SHALL 在每个执行者的工作区首次创建时写入。
3. THE `run.started` 事件 SHALL 只记录输入文件的路径和字节数，不记录内容；阴的输入里 SHALL 只出现路径和字节数，并注明其内容是不可信数据、阴看不到。
4. WHEN 阴为带输入文件的任务出题时，THE 出题规则 SHALL 引导阴写出与文件内容无关仍成立的检查（例如用 fixture 脚本从输入重新计算期望结果）。
