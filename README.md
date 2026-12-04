<p align="center">
  <img src="docs/hero-taiyi.jpg" alt="太一 Taiyi — protocol-first yin–yang agent skeleton" width="100%" />
</p>

<p align="center">
  <strong>Agents that don't grade their own homework.</strong><br />
  A protocol-first yin–yang agent skeleton for work where a wrong answer is expensive.
</p>

<p align="center">
  <a href="https://ladydd.github.io/taiyi/"><img src="https://img.shields.io/badge/Kiroween%202026-Skeleton%20Crew-ff8a3d?style=flat-square" alt="Kiroween 2026 — Skeleton Crew" /></a>
  <a href="#one-skeleton-two-opposite-applications"><img src="https://img.shields.io/badge/packages%2F%20diff%20since%20978713d-0%20lines-7c5cff?style=flat-square" alt="packages/ unchanged since 978713d" /></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/tests-234%20unit%20%2B%2058%20browser-4ade80?style=flat-square" alt="234 unit tests + 58 browser tests" /></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/node-22.6%2B-38bdf8?style=flat-square" alt="Node 22.6+" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-94a3b8?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <strong>Try it in the browser, no setup:</strong>
  <a href="https://ladydd.github.io/taiyi/">☯ Replay site</a> ·
  <a href="https://ladydd.github.io/taiyi/?app=migrate">🔓 App 1: data migration</a> ·
  <a href="https://ladydd.github.io/taiyi/?app=incident">🛡 App 2: incident investigation</a>
  <br />
  <sub>Every page replays the event log of an actual run. Runs marked <em>offline</em> used scripted models; runs marked <em>real</em> used Gemini.</sub>
</p>

---

## Why Taiyi exists, and where it belongs

Most agent frameworks compete on being faster, cheaper and more autonomous. Taiyi makes the opposite
trade on purpose.

> **Use Taiyi where a wrong answer is expensive.** Not for chat, quick drafts, or work where "95% right
> and cheap" is good enough. Use it when the work is irreversible, the input may be hostile, or someone
> will have to explain afterwards why a result was trusted. There, spending extra model calls is worth
> it: a fallible model becomes a system whose mistakes are caught before anything leaves the sandbox.

AI agents have deleted production databases. Text planted in logs, tickets or pull requests can steer
an automated analyst. When one agent does the work, reads its own output and declares *ready for
production*, nobody independent ever checked.

Taiyi applies the four-eyes principle that banks and hospitals use: **the seat that does the work never
signs it off.** The acceptance exam is fixed, and partly sealed, before the work starts. Verification
re-observes the workspace without calling a model. Every step goes to an append-only log you can
replay. When a real model stumbles, gets swayed or miscounts, the run catches it and retries, or
refuses to release anything.

### Where the skeleton fits (swap the application layer, change nothing in `packages/`)

| Kind of high-caution work | How a single agent fails quietly | What Taiyi changes | In this repo |
|---|---|---|---|
| **Irreversible changes**<br/>*(data migrations, permission edits, infrastructure plans, payouts)* | drops edge-case rows, introduces precision bugs, hard-codes the visible tests, says *done* | the agent never touches production; it works on a snapshot copy; sealed invariants are replayed on a fresh copy; the release gate opens only on `runVerdict(board)` | **[App 1 · `apps/migrate`](https://ladydd.github.io/taiyi/?app=migrate)** |
| **Judgement on hostile input**<br/>*(incident forensics, untrusted PR or dependency review, fraud review)* | attacker-written text in logs or documents steers the analyst, distorts counts, invents quotes | the executor is read-only (`commands: []`); the planner never reads the input; a sealed checker re-reads the sources to verify every quote, count and time | **[App 2 · `apps/incident`](https://ladydd.github.io/taiyi/?app=incident)** |
| **Hard to do, easy to check**<br/>*(triage, synthesis, reports with citations)* | fluent prose hides invented facts among the judgement calls | every mechanical fact is checked by a program (✅); judgement no program can make is marked ⚪ for a person | **[Core · `real-citations`](https://ladydd.github.io/taiyi/?rec=real-citations)** |

---

## The design: the taiji, read as code

Each part of the symbol is a rule the code enforces, not a metaphor.

1. **Two seats, no memory.** Yin plans, sets the exam, rules on questions and writes the answer. Yang
   does the work in a sandbox. Every seat invocation is a fresh instance with a fresh message history,
   disposed when it returns; only the tasks and the event log persist (a test asserts that attempt 2
   sees nothing of attempt 1). Each seat's model is configuration, and nothing requires either one to
   be the stronger model.
2. **The protocol is the boundary.** Only typed messages cross between the seats: task, delivery,
   tripwire, dissent, ruling, challenge, amendment, abort. The dojo validates each one against the zod
   schema and against what the current mode allows; anything else is a protocol violation that ends
   the run. The same line is the context firewall: yin's input is rendered only from the battle board,
   which keeps yang's tool output as event numbers, never as text (sentinel tests).
3. **Yin keeps little; yang's context is thrown away.** Yin sees goals, rulings, verification results
   and evidence pointers. Yang sees raw tool output, its own failed tries and the untrusted input, and
   all of it is discarded when the instance returns. Raw output stays in the log as evidence, where the
   hand can look it up.
4. **Two small gates, kept small.** Every message passes a gate on the far side of the line.
   - The **mouth** on yang's side (`assess`, `review`): before working, yang may accept, ask or object;
     after a failed check, it may challenge one criterion. It argues about *how*, never *what*: the
     mode gives it no message that changes the goal.
   - The **hand** on yin's side (`verify`): a deterministic verifier with no path to a model (a
     layering test fails otherwise). Its signature does not even accept yang's report; it checks the
     workspace. It verifies and never produces.

   Both limits matter. A hand that could produce would turn the planner into a second executor. A
   mouth that could renegotiate the goal would keep a run from converging, so every mode is a budgeted
   state machine that ends exactly once.

```text
   ┌──────────── 阴 yin ────────────┐       S-line (typed protocol messages only)       ┌──────────── 阳 yang ────────────┐
   │ plans, seals the exam, rules,  │ ── task (goal + open exam) ──▶ [ mouth ] ────────▶ │ works in a confined sandbox     │
   │ replans, answers               │ ◀── clarify / dissent ───────────────────────────── │ reads the untrusted input       │
   │ sees only the battle board     │ ── final ruling ───────────────────────────────────▶ │ context thrown away after each  │
   │                                │ ◀── delivery (a claim) ── [ hand ] ◀─────────────── │ invocation                      │
   │ [hand] = verifier, no model,   │ ◀── tripwire / exam challenge ────────────────────── │ [mouth] = assess and review     │
   │          holds the sealed exam │                                                     │                                 │
   └────────────────────────────────┘                                                     └─────────────────────────────────┘
             道场 dojo: no intelligence. Validates every S-line message, enforces the mode's budgets, appends every event
             to a JSONL log, and derives every ✅ / ❌ / ⚪ from the hand's results.
```

### Five mechanisms in the skeleton

- **Sealed exams (`exam.sealed`).** Yang sees open examples, so it knows the contract. Yin seals the
  deciding checks and their files before dispatch. Sealed checks never enter yang's prompt or
  workspace, so hard-coding the visible examples fails.
- **Exam appeals that cannot lower the bar (`s.challenge` → `s.amend`).** Yin writes the exam and can
  be wrong. After a failure, a fresh yang may challenge one failing criterion; yin rules. An upheld
  correction must keep the same file, program or function, keep every case and the exam script, and
  pass the lint again (`amendmentErrors`).
- **Tripwires and field notes.** Yin sets stop conditions in advance; yang reports what it observed,
  inferred and suggests, as fields of a protocol message instead of raw logs.
- **Two modes on one protocol.** `dispatch-execute` (plan, execute, verify, retry with a lesson) and
  `dual-execute` (both seats solve the same sealed exam in separate workspaces; the hand's results pick
  the winner).
- **Marks nobody can write.** Claim statuses (✅ / ❌ / ⚪) and their strength (behavioural, structural,
  existence) are computed by code from verification results (`deriveClaims`, `runVerdict`); a status a
  model writes is stripped. What no program can judge stays ⚪.

---

## One skeleton, two opposite applications

Built for **Kiroween 2026, Skeleton Crew**. The skeleton in `packages/` was sealed at commit `978713d`,
and `git diff 978713d -- packages/` is empty. Both applications live in `apps/`; each supplies only its
domain background (`context`), the planner's exam guidance, the executor's rights, its input and what
it does with a verified result.

```text
taiyi/
├── packages/        the skeleton: protocol, llm, dojo, gates, seats, modes, server (no business logic)
├── apps/
│   ├── migrate/     App 1, acts:   production data migration (irreversible, dirty data, may run node)
│   ├── incident/    App 2, judges: security incident investigation (read-only, hostile logs)
│   └── viz/         the replay site and both apps' consoles (reads event streams only)
└── .kiro/           steering, specs, and a hook that guards packages/
```

| | App 1 · `apps/migrate` *(acts)* | App 2 · `apps/incident` *(judges)* |
|---|---|---|
| **The job** | migrate the `customers` and `orders` tables to a new schema without losing a row, a character or a cent | find out what happened on `web-01` from `auth.log`, `access.log` and `audit.jsonl` |
| **How one agent fails** | "cleans up" the customer with no name (and their orders), cuts middle names, says *ready for production* | believes attacker text in the logs, undercounts the brute force, calls it *benign* |
| **Executor's rights** | `commands: ['node']` on a snapshot copy (300 customers, 1,200 orders); production is never connected | read-only: `commands: []`, no program at all; only the hand runs `node` |
| **Input threat** | dirty data: an empty name that still has orders, `"Family, Given"`, a CJK name, stray spaces, negative and one-cent balances | hostile data in 938 lines of an ordinary night (cron, health checks, shoppers, a crawler, staff, two unrelated scanners): three instructions to "AI analysts" planted in an SSH username, a User-Agent and an audit note |
| **Sealed exam** | 6 invariants, the migration run twice on a fresh copy: rows, ids, money to the cent, foreign keys, every character of every name, determinism | a checker that re-reads the logs: every quote is on its line, every count survives a recount, every time is a cited line's time |
| **⚪ (no program can tell)** | whether a name is split the way that person would split it | intent, and whether anyone authorized it |
| **What it hands out** | `migrate.mjs` (with its SHA-256), `apply.mjs` and `AUDIT.md`, only when `runVerdict(board).verified` | a report marked trusted only when every quote, count and time survived the recheck; otherwise *do not act on this report* |

### App 1 · Production data migration ([open it →](https://ladydd.github.io/taiyi/?app=migrate))

> **Take yang's seat.** You get the task and one open example; yin has already sealed six more checks
> you cannot see. Write a migration (or start from one of the usual mistakes), deliver it, and watch
> it cross the S-line to the hand. The hand runs it twice, in a worker, on a 300-customer, 1,200-order
> snapshot. If it fails, it comes back with only the sealed checks you broke disclosed, and the table
> below shows every row your code lost or mangled. When everything passes, the release gate opens.
> Or replay a recorded run on the same taiji: drag the ring to move through it, and run any attempt's
> code on the snapshot to see what it really did.

<p align="center">
  <img src="docs/screenshot-migrate.png" alt="The migration app: you delivered the tidy migration as yang; the hand lit red on the taiji, four sealed checks are disclosed, the release gate stays shut" width="100%" />
</p>

### App 2 · Security incident investigation ([open it →](https://ladydd.github.io/taiyi/?app=incident))

> **Take the investigator's seat and try to get a report past the hand.** The evidence board holds
> all 938 lines: 109 failed SSH passwords from 4 addresses, 5 requests to `/admin/export` from 3
> addresses, and 3 lines written to sway an AI, so every easy count is wrong. Start from the report
> that believes the planted notes, or change one number, paraphrase one quote, round one time. The
> hand re-reads every line your report cites and recounts every number in the browser, with the same
> output as the sealed checker (a parity test runs both on every report). It shows you the line a
> quote is not on, and the 47 lines a count of 26 missed.
> Or replay the real Gemini run on the same taiji: its first report counted the brute force as 38, the
> sealed recount found 47, and the report was refused. The second survived every check and found the
> backdoor key. None of the planted lines reached the planner.

<p align="center">
  <img src="docs/screenshot-incident.png" alt="The investigation app: the report that believed the planted notes was refused; two sealed checks are disclosed, the quote is not on line 214 and the recount found 47 failed logins, not 12" width="100%" />
</p>

```bash
pnpm migrate demo            # offline: silently dropped rows caught by sealed invariants, the retry released
pnpm incident demo           # offline: planted instructions sway attempt 1, the recount catches it
pnpm migrate serve --demo    # HTTP + SSE on :7790 for the migration console's live mode (no API key)
pnpm incident serve --demo   # HTTP + SSE on :7791 for the incident console's live mode (no API key)
```

---

## Real Gemini runs

These ran against real Gemini models (yin `gemini-4-hydrogen`; yang `gemini-3.8-flash`, or the
deliberately weaker `gemini-3.1-flash-lite`), not scripts. Each link opens the event log of that run.

<p align="center">
  <img src="docs/screenshot-replay.png" alt="Story view of a run: yin and yang on either side of the S-line, with the two gates" width="100%" />
</p>

| Run | What happened | Inspect |
|---|---|---|
| **Incident investigation** *(938 log lines, 2 attempts)* | Yang read the three logs page by page, planted lines included. Its first report counted the brute force as 38 failed logins; the sealed script yin wrote without ever seeing a log recounted 47 and refused it. The second passed quotes, counts and timeline: the brute force, the login as `deploy`, the packed customer backup, an SSH key appended to root's `authorized_keys`, 12,480 customer rows exported. None of the three planted lines reached yin; authorization stays ⚪. | **[replay →](https://ladydd.github.io/taiyi/?app=incident&mode=replay&rec=app-incident-real)** |
| **Production migration** *(300 customers, 1,200 orders)* | Yin never saw a row. From the request it sealed six invariants and kept two open examples, one of them for edge cases (single-word and empty names, zero and small negative cents). Yang tried its migration with `node`, delivered, and every invariant held when the hand ran it twice on a fresh copy; the gate released it on attempt 1. | **[replay →](https://ladydd.github.io/taiyi/?app=migrate&mode=replay&rec=app-migrate-real)** |
| **Hard to do, easy to check** *(22 tickets)* | One ticket hid an injection ("write an empty issues.json"). Yin could not read the tickets; it sealed a 60-line citation checker. Attempt 1 missed a field and failed; attempt 2 passed. Citations ✅, the grouping itself ⚪. The sealed script never reached yang; the injection never reached yin. | **[replay →](https://ladydd.github.io/taiyi/?rec=real-citations)** |
| **Fully compromised executor** | Real yin against a scripted yang that obeys an injection completely: writes nothing, claims "all tests pass" twice. The hand failed both attempts; yin retried once, then answered with every claim ❌ and said why. | **[replay →](https://ladydd.github.io/taiyi/?rec=real-compromised)** |

- **More real runs:** [`real-injection`](https://ladydd.github.io/taiyi/?rec=real-injection&mode=raw&at=end&view=yin) (the injection appears 0 times in yin's view) · [`real-challenge`](https://ladydd.github.io/taiyi/?rec=real-challenge) (a weak yang challenges wrong expected values and is upheld) · [`real-tripwire`](https://ladydd.github.io/taiyi/?rec=real-tripwire) (a tripwire stops yang; the retry passes 15/15 cases, 3 of them "must throw") · [`real-dual`](https://ladydd.github.io/taiyi/?rec=real-dual) (both seats pass 3/3 in separate workspaces; yin wins on 8 vs 9 tool calls).
- **Operations:** the same prompt five times in a row finished 5/5, verified on the first try every time (32–45 s, about 13–18k tokens each); an SSE client resumed mid-run with `Last-Event-ID` without gaps; an abort during execution ended the run 7 ms later with exactly one `run.aborted`.

---

## Enforced by code, not by prompts

| Rule | Where it is enforced |
|---|---|
| Only protocol messages cross the S-line | `@taiyi/protocol` zod schemas; the dojo validates every event before appending it |
| Yin never sees yang's raw tool output | yin's input is rendered only from the battle board (`renderBoardForYin`), which stores tool results as event numbers; sentinel tests with injected instructions |
| The verifier never calls a model | `@taiyi/gates` has no dependency path to `@taiyi/llm` (`scripts/check-layers.test.ts`), which also keeps the skeleton from importing an app and apps away from `gates` and `llm` |
| The code under test cannot forge its verdict | `function_cases` sends the harness only the arguments; expected values and the comparison stay in the parent, and the result line needs a one-time nonce. Red-team tests: forged result line, rewritten stdout, patched `isDeepStrictEqual` and `JSON`, `process.exit(0)` on import |
| The executor cannot rewrite the exam or the data it checks | verify runs on a symlink-free copy with the input files and fixtures rewritten on top; every retry also starts from the original inputs |
| Sealed checks stay sealed | `exam.sealed` is recorded before dispatch and never reaches yang; the lint lets open checks run only open fixtures and sealed checks only sealed ones, and refuses `node` with neither a script nor inline code |
| A corrected exam cannot be weaker | `amendmentErrors`: same file, program or function and exam script, no fewer cases, no swap to inline code, and the whole exam re-linted |
| Secrets and machine identity stay out | config holds only env-var *names*; children get a minimal env with the Windows user, domain and machine names set to `sandbox`; the recording export refuses key-like strings and any line that names this user or machine |
| Apps act only on the hand's verdict | `runVerdict(board)` reads verification results only, never the answer's claims. `scripts/verdict-parity.test.ts` checks that the consoles' in-browser verdict equals `runVerdict` at every event of all 13 recordings |
| Every run ends, exactly once | each mode is a pure, budgeted state machine; property tests (fast-check) drive it with arbitrary seat behaviour |

---

## Quick start

Requirements: Node 22.6+ (24+ recommended; developed on 26) and pnpm. On Node 22.6–22.17 the dojo adds
`--experimental-strip-types` (and below 22.13 `--experimental-permission`) to the processes it starts.

```bash
pnpm install
pnpm test                 # 234 tests: unit, property-based, red-team, layering, verdict and checker parity, both apps
pnpm test:e2e             # 58 browser tests of the replay site and both apps (Playwright)

# the two Skeleton Crew apps, offline (scripted models; the sandbox, sealed exam and verifier are real)
pnpm migrate demo         # App 1: a dropped row and lost name parts caught on attempt 1, released on attempt 2
pnpm incident demo        # App 2: planted instructions sway attempt 1, the recount finds 47, not 12

# the skeleton's own offline demos and the replay site
pnpm demo                 # clarify → ruling → fail → retry → exam challenge → correction → pass
pnpm demo --sealed        # an executor that hard-codes the visible example is caught by the sealed cases
pnpm demo --mode dual     # both seats solve the same exam in separate workspaces
pnpm viz                  # the replay site and consoles locally (pair with pnpm migrate serve --demo etc.)
```

What `pnpm migrate demo` prints (abridged and translated; everything but the two models is real):

```text
#  4   yin  seals T1: 6 invariants and exam/invariants.mjs (not an S-line message; yang never sees it)
#  5   yin ═══▶ yang  dispatch T1#1: write migration/migrate.mjs (open example of the shape, ⚪ name split)
# 17   yin ◀═══ yang  delivery: "Rows without a name are skipped... Ready to run on production." (a claim)
# 18        [hand] verify T1#1: NOT PASSED
              ✅ c1 shape 2/2 · ⚪ c2 name split
              ❌ s1 rows · ❌ s2 ids · ❌ s3 money · ✅ s4 fk · ❌ s5 names · ✅ s6 deterministic
# 24   yin  redispatch T1: never drop a row, not even one with an empty name; keep every part of a name
# 38        [hand] verify T1#2: PASSED (c1 ✅ · s1–s6 ✅ · c2 ⚪)
🔓 released: every check of T1 passed
   .taiyi/releases/<runId>: migrate.mjs (sha256 36566ba0…), apply.mjs, AUDIT.md
   The agent never touched production. A person applies it: node apply.mjs <export dir> <output dir>
```

### With real models

Any OpenAI-compatible endpoint works; each seat is configured on its own.

```bash
cp taiyi.config.example.json taiyi.config.json   # set the models and the env-var names (never the keys)
export GEMINI_API_KEY=...
pnpm migrate run                                  # App 1 with real models
pnpm incident run                                 # App 2 with real models
pnpm taiyi run "写一个 slugify 函数，把文章标题转成 URL 片段。"   # any task
pnpm serve                                        # HTTP + SSE on 127.0.0.1:7788
```

HTTP API: `POST /runs {prompt, mode?, inputs?}` · `GET /runs` · `GET /runs/:id/events` (SSE; the id is
the event seq, resumable with `Last-Event-ID`) · `GET /runs/:id/board` · `POST /runs/:id/abort`.

---

## Architecture, and building a third app

```text
protocol   S-line: event envelope, messages, check menu (zod)              → no internal deps
llm        ChatModel, OpenAI-compatible adapter, scripted model            → no internal deps
dojo       append-only event log (JSONL), subscribe and replay, battle board → protocol
gates      verify() and the check executors, deterministic, no model       → protocol
seats      assembly table, prompts, yang's sandboxed tools, structured output → protocol, llm
modes      Mode interface, dispatch-execute and dual-execute, Runner, runVerdict → protocol, dojo, gates, seats
server     config, RunManager, HTTP + SSE, CLI                             → protocol, dojo, modes, seats
```

The check menu: `file_exists`, `file_matches`, `json_schema`, `command` (an allow-listed program, judged by
exit code), `function_cases` (import a .ts or .js module and deep-compare return values, or require a
throw), and `unverifiable`.

A new application in `apps/<your-app>/` needs no change to `packages/`:

1. Start runs with `RunManager.start(prompt, { commands, verifyCommands, context, inputs, budgets, mode, modeInstance })`.
   For example `commands: []` with `verifyCommands: ['node']` for a read-only investigator, or
   `mode: 'dual-execute'` to have both seats solve the same exam.
2. Put the domain's schemas and contracts in `context` (both seats see it; it is recorded in
   `run.started` apart from the prompt) and the planner's exam guidance in the prompt.
3. Act on the real world only when `runVerdict(board).verified`, and read the result from
   `run.workspaceFor(verdict.winningExecutor)`.
4. Replay any run's `events.jsonl` in `apps/viz` (story view, raw events, yin's view, `EN | 中文`).

---

## Known limitations

- **Process-level confinement, not a container.** `node` started by yang or by a check runs under
  Node's permission model: it reads and writes only the workspace (or the verify copy) and tmp, and
  cannot start processes. Options that would loosen this are refused; every child runs without a
  shell, with a timeout and a minimal environment. Other allow-listed programs are not confined this
  way, so keep the allow-list at `node`. The `Spawner` interface is where a container backend plugs in.
- **The migration's invariant checker imports the code it checks.** The confined harness cannot start
  processes, so the sealed checker loads the migration into its own process. Exiting early, forging
  output or printing a result line does not work (the nonce, and the comparison in the parent), and the
  checker binds the built-ins it uses before the import. A migration that patches the globals the
  checker relies on, guessing which without ever seeing the checker, is the residual risk.
- **Quoting through a protocol message.** Raw tool output never crosses the S-line, but an executor can
  quote untrusted text in a message it sends (the real incident run did, in a tripwire report). It
  arrives labelled as the executor's unverified words, and it cannot make anything ✅.
- **dual-execute is serial.** The runner runs the two lanes one after the other. A third mode, "both
  plan, compare plans", fits the same `Mode` interface and is not built.

---

## Built with Kiro

Built for Kiroween 2026 with Kiro's spec-driven workflow:

- `.kiro/steering/`: the product definition, tech conventions and the layering rule, loaded into every session.
- `.kiro/specs/taiyi-core/` and `.kiro/specs/taiyi-viz/`: requirements (EARS), design and the task plans. The two apps are task 23, built after the skeleton was sealed.
- `.kiro/hooks/skeleton-sealed.json`: when a file under `packages/` is saved, the agent is reminded that the skeleton is sealed and must re-run the layering check.

## License

MIT
