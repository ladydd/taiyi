---
inclusion: always
---

# Project structure

```
taiyi/
├─ .kiro/
│  ├─ steering/          项目上下文（product / tech / structure）
│  └─ specs/
│     └─ taiyi-core/     后端核心 spec（requirements / design / tasks）
├─ packages/
│  ├─ protocol/          S 线：事件信封、协议消息、检查项类型（zod）。只依赖 zod
│  ├─ llm/               模型适配层：ChatModel 接口、OpenAI 兼容适配器、脚本模型。不依赖其他内部包
│  ├─ dojo/              道场：事件日志、订阅、战况板投影、重放。依赖 protocol
│  ├─ gates/             两道门里确定性的那一半：verify 与检查执行器。依赖 protocol，禁止依赖 llm
│  ├─ seats/             座位：相位组装（prompt + 工具 + 模型）、阳位工具集与沙箱、assess、结构化输出。依赖 protocol、llm
│  ├─ modes/             模式：Mode 接口与"派活-执行"模式（纯状态机），以及驱动它的 runner。依赖 protocol、dojo、gates、seats
│  └─ server/            HTTP + SSE 接口、CLI、配置加载。依赖 modes、dojo、seats、protocol
├─ apps/
│  └─ viz/               前端可视化（另起 spec，暂未创建）
├─ scripts/              仓库级脚本，比如依赖分层检查
├─ reference/            私有参考资料（已 git-ignore，永不提交）
└─ .taiyi/               运行时数据：runs/<runId>/ 下的事件日志、沙箱、验证副本（已 git-ignore）
```

## 分层规则
- 依赖只能单向向下，禁止反向依赖：`protocol` ← `dojo` / `gates` / `seats` ← `modes` ← `server`；`llm` 只被 `seats` 依赖。
- 规则由 `scripts/check-layers` 的测试来强制。违反规则的 PR 一律视为错误。
- 判断一段代码该放在哪一层，按它属于下面哪种情况：跟模型对话的放 `llm`，属于协议本身的放 `protocol`，属于秩序的放 `dojo`、`modes`，属于智能的放 `seats`，确定性验证放 `gates`。

## 私有参考资料（`reference/`，永不提交）
- `reference/yinyang-design-philosophy.md`：阴阳宪法 v0.2，是设计的最终依据。spec 与它冲突时，以 steering 和 spec 中记录的本次取舍为准。
- `reference/history.txt`：早期的设计对话，只作参考。
- `reference/design-notes.md`：对 `history.txt` 的整理。
