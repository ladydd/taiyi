# 太一 Taiyi

**A protocol-first yin–yang agent runtime. Agents that don't grade their own homework.**

Taiyi turns one LLM call into one *太极 call*: a prompt goes in, an answer comes out — but inside, two
seats (阴 yin and 阳 yang) work across a single message protocol, the **S-line**, and every message
that crosses it passes a gate on the far side:

```
   ┌──── 阴 yin ────┐          S-line (protocol messages only)        ┌──── 阳 yang ────┐
   │ plans, rules,  │ ── task (goal + criteria + exam) ──▶ [mouth] ─▶ │ executes in a   │
   │ replans,       │ ◀── dissent / clarify ─────────────────────────  │ sandbox with    │
   │ answers        │ ── ruling (final) ─────────────────────────────▶ │ narrow tools    │
   │                │ ◀── delivery (a claim) ── [hand] ◀─────────────  │                 │
   │ sees only the  │ ◀── tripwire ──────────────────────────────────  │ context is      │
   │ battle board   │                                                  │ thrown away     │
   └────────────────┘                                                  └─────────────────┘
                     道场 dojo: no intelligence — passes messages, enforces the mode's rules,
                     appends every event to an append-only log. The log is the system.
```

The two small circles of the taiji symbol are the two gates:

- **The mouth inside yang** — `assess(task)`: before working, yang may accept, ask, or object — about *how*, never *what*.
- **The hand inside yin** — `verify(evidence)`: after yang delivers, a **deterministic** verifier (no LLM, enforced by the dependency graph) checks the real workspace against criteria fixed *before* the work started. Yang's report is never read.

The answer you get back marks every claim ✅ verified / ❌ failed / ⚪ unverified. Those marks are
derived from verification results; yin cannot set them.

## What is enforced by code, not by prompts

| Rule | Where it is enforced |
|---|---|
| Only protocol messages cross between yin and yang | `@taiyi/protocol` zod schemas; the dojo validates every event before appending |
| Yin never sees yang's raw tool output (context firewall, prompt-injection barrier) | Yin's inputs are rendered only from the battle board, which stores tool results as seq pointers. E2E test with a sentinel + injected instruction |
| The verifier never calls a model | `@taiyi/gates` has no path to `@taiyi/llm` — a layering test fails otherwise |
| The examinee cannot edit the exam | Criteria and fixtures live in the dispatch message; verify runs on a copy with fixtures re-written on top |
| Retries cannot move the goalposts | A redispatch is built mechanically from the previous dispatch; criteria are copied unchanged |
| Claim status comes from evidence | `deriveClaims` computes it from verify reports; any status field yin writes is stripped |
| Every run ends, exactly once | The mode is a pure state machine with budgets; a property test drives it with arbitrary seat behaviour |
| Secrets stay out | Config holds only env-var *names*; key-like fields are rejected; child processes get a minimal env |

## Quick start

Requirements: Node 22+ and pnpm.

```bash
pnpm install
pnpm test            # 81 tests: unit, property-based (fast-check) and end-to-end
pnpm demo            # offline walkthrough, no API key needed
```

`pnpm demo` replays the walkthrough below with scripted models. Everything except the two models
is real: the dojo, the S-line checks, the sandboxed tools, the verifier executing the code in a
child process, and the derived answer.

```
阴 ═══▶ 阳  任务下达 T1#1: 实现 slugify(title)…        c1 file_exists · c2 function_cases · c3 unverifiable
       [嘴] assess: clarify — 是允许所有 Unicode 字母，还是只保留中文？
阴 ═══▶ 阳  裁决 r1: 允许所有 Unicode 字母和数字。
阴 ◀═══ 阳  交付: 已实现 src/slugify.ts，自测通过 (claim, unverified)
       [手] verify T1#1: NOT PASSED   ❌ c2 case 2 returned "多余--空格", expected "多余-空格"
  阴 决策: redispatch T1 — 连续的分隔符要合并成一个        ← fresh yang, same exam
阴 ◀═══ 阳  交付: 连续分隔符已合并为一个
       [手] verify T1#2: PASSED
  ✅ src/slugify.ts 已实现，3 个用例全部通过
  ⚪ 性能足够好                                           ← honestly unverified
```

### With real models

Any OpenAI-compatible endpoint works. Each seat is configured independently — nothing says which one
must be stronger. Verified end to end against Gemini's `/v1beta/openai` endpoint (yin
`gemini-4-hydrogen`, yang `gemini-3.8-flash`): multi-turn tool calls with thought signatures,
structured output, and all five check kinds including `json_schema` and a fixture-driven `command`.

```bash
cp taiyi.config.example.json taiyi.config.json   # edit models; keys stay in env vars
export DEEPSEEK_API_KEY=...  GEMINI_API_KEY=...
pnpm taiyi run "写一个 slugify 函数，把文章标题转成 URL 片段。"
pnpm taiyi replay <runId>
pnpm serve           # HTTP + SSE on 127.0.0.1:7788
```

HTTP API: `POST /runs {prompt}` · `GET /runs` · `GET /runs/:id/events` (SSE; `id` = event seq,
resumable with `Last-Event-ID`) · `GET /runs/:id/board` · `POST /runs/:id/abort`.

## Packages

```
protocol  S-line: event envelope, messages, check menu (zod)            → no internal deps
llm       ChatModel, OpenAI-compatible adapter, scripted model          → no internal deps
dojo      append-only event log (JSONL), subscribe/replay, battle board → protocol
gates     verify() and the check executors — deterministic, no LLM      → protocol
seats     assembly table, prompts, yang's sandboxed tools, structured output → protocol, llm
modes     Mode interface, the dispatch–execute state machine, Runner    → protocol, dojo, gates, seats
server    config, HTTP + SSE, CLI                                       → protocol, dojo, modes, seats
```

The check menu: `file_exists`, `file_matches`, `json_schema`, `command` (allow-listed, exit code),
`function_cases` (import a .ts/.js module and deep-compare return values), and `unverifiable`.

## Known limitations

- **Process-level confinement, not a container.** `node` launched by yang or by a check runs under
  Node's permission model (`--permission`): it can read and write only the run's workspace (or the
  verify copy) and tmp, and it cannot start further processes. Options that would loosen this
  (`--allow-*`, `--import`, `-r`, …) are refused. Every child runs without a shell, with a timeout
  and a minimal environment (no API keys). Other allow-listed programs are not confined this way,
  so keep the allow-list at `node`. The `Spawner` interface is where a Docker backend plugs in.
- One mode so far (yin dispatches, yang executes). The `Mode` interface is built for others, e.g.
  "both execute, compare by verification".

## Built with Kiro

This project was built for Kiroween 2026 with Kiro's spec-driven workflow:

- `.kiro/steering/` — product definition, tech conventions and the layering rule, loaded into every session.
- `.kiro/specs/taiyi-core/` — requirements (EARS), design and the task plan the implementation follows.

## License

MIT
