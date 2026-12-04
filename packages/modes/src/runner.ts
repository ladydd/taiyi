import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  isSLine,
  isTerminal,
  type Criterion,
  type EventDraft,
  type ExamAmendment,
  type InputFile,
  type Ruling,
  type Seat,
  type TaiyiEvent,
  type TaskBody,
  type TaskDispatch,
} from '@taiyi/protocol';
import { projectBoard, type Board, type EventLog } from '@taiyi/dojo';
import { amendmentErrors, lintExam, materializeFixtures, nodeSpawner, verify, type Spawner } from '@taiyi/gates';
import {
  assessTask,
  executeTask,
  reviewFailure,
  yinAdjudicate,
  yinAnswer,
  yinPlan,
  yinReplan,
  yinRule,
  type SeatEnv,
  type ToolRecorder,
} from '@taiyi/seats';
import { applyAmendments, buildLane, buildRedispatch, compareLanes, deriveClaims, newDispatch } from './claims';
import type { Action, Mode } from './types';

/*
 * The runner is the executing half of the dojo. It holds no intelligence: every "what next" comes
 * either from the mode (rules) or from a seat (intelligence). It runs actions one at a time,
 * checks every S-line message against the mode before it is appended, and guarantees exactly one
 * terminal event.
 */

export interface RunnerOptions<S> {
  prompt: string;
  log: EventLog;
  mode: Mode<S>;
  models: SeatEnv['models'];
  /** Run directory: workspace/ (yang), workspace-yin/, verify/, tmp/ live here. */
  runDir: string;
  commands: readonly string[];
  toolOutputMaxChars?: number;
  commandTimeoutMs?: number;
  temperature?: Partial<Record<Seat, number>>;
  spawner?: Spawner;
  /** Config snapshot recorded in run.started. Must not contain secrets. */
  configSnapshot?: Record<string, unknown>;
  /** User-provided files, placed in every executor's workspace. Yin only ever sees their names. */
  inputs?: InputFile[];
}

export class AbortedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'AbortedError';
  }
}

/** The deterministic exam check handed to yin's seat: lint errors send the exam back. */
const examCheck = (body: TaskBody) => lintExam(body).errors;

export class Runner<S> {
  readonly controller = new AbortController();
  private state: S;
  private readonly queue: Action[] = [];
  private terminal = false;
  private abortReason: string | undefined;
  private instanceNo = 0;
  readonly workspace: string;
  private readonly tmpDir: string;
  private readonly spawner: Spawner;

  constructor(private readonly o: RunnerOptions<S>) {
    const init = o.mode.init();
    this.state = init.state;
    this.queue.push(...init.actions);
    this.workspace = join(o.runDir, 'workspace');
    this.tmpDir = join(o.runDir, 'tmp');
    this.spawner = o.spawner ?? nodeSpawner;
    mkdirSync(this.tmpDir, { recursive: true });
  }

  get log(): EventLog {
    return this.o.log;
  }

  board(): Board {
    return projectBoard(this.o.log.read());
  }

  private readonly prepared = new Set<Seat>();

  /** Each executing seat works in its own workspace, which starts with the user's input files. */
  workspaceFor(executor: Seat): string {
    const dir = executor === 'yang' ? this.workspace : join(this.o.runDir, `workspace-${executor}`);
    mkdirSync(dir, { recursive: true });
    if (!this.prepared.has(executor)) {
      this.prepared.add(executor);
      materializeFixtures(dir, this.o.inputs ?? []);
    }
    return dir;
  }

  /** Append an event: S-line kinds are checked against the mode first; then the mode reacts. */
  private emit(draft: EventDraft): TaiyiEvent | undefined {
    if (this.terminal) return undefined;
    if (isSLine(draft.kind) && !this.o.mode.allowed(this.state).has(draft.kind)) {
      const where = this.o.mode.describe(this.state);
      this.o.log.append({ kind: 'dojo.violation', actor: 'dojo', payload: { state: where, kind: draft.kind, message: `"${draft.kind}" is not allowed in ${where}` } });
      this.finish({ kind: 'run.failed', actor: 'dojo', payload: { reason: `protocol violation: "${draft.kind}" in ${where}` } });
      throw new Error(`protocol violation: "${draft.kind}" in ${where}`);
    }
    const e = this.o.log.append(draft);
    const r = this.o.mode.next(this.state, e);
    this.state = r.state;
    this.queue.push(...r.actions);
    if (isTerminal(e.kind)) this.terminal = true;
    return e;
  }

  private finish(draft: EventDraft): void {
    if (this.terminal) return;
    this.emit(draft);
    this.terminal = true;
  }

  /** Abort from outside (HTTP, CLI). Safe to call at any time, any number of times. */
  abort(reason = 'aborted by user'): void {
    if (this.terminal || this.abortReason) return;
    this.abortReason = reason;
    this.emit({ kind: 's.abort', actor: 'user', payload: { reason } });
    this.controller.abort(new AbortedError(reason));
  }

  async run(): Promise<Board> {
    this.emit({
      kind: 'run.started',
      actor: 'user',
      payload: {
        prompt: this.o.prompt,
        modeId: this.o.mode.id,
        config: this.o.configSnapshot ?? {},
        inputs: (this.o.inputs ?? []).map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content, 'utf8') })),
      },
    });
    this.workspaceFor('yang');
    try {
      while (this.queue.length && !this.terminal) {
        if (this.abortReason) break;
        await this.exec(this.queue.shift()!);
      }
      if (!this.terminal) {
        if (this.abortReason) this.finish({ kind: 'run.aborted', actor: 'dojo', payload: { reason: this.abortReason } });
        else this.finish({ kind: 'run.failed', actor: 'dojo', payload: { reason: `mode stalled in ${this.o.mode.describe(this.state)}` } });
      }
    } catch (e) {
      if (this.abortReason) this.finish({ kind: 'run.aborted', actor: 'dojo', payload: { reason: this.abortReason } });
      else this.finish({ kind: 'run.failed', actor: 'dojo', payload: { reason: e instanceof Error ? `${e.name}: ${e.message}` : String(e) } });
    }
    return this.board();
  }

  private env(): SeatEnv {
    return {
      models: this.o.models,
      ...(this.o.temperature ? { temperature: this.o.temperature } : {}),
      newId: () => `inst-${++this.instanceNo}`,
      signal: this.controller.signal,
      timeoutMs: this.o.mode.budgets.seatTimeoutMs,
      lifecycle: {
        invoked: (p) => this.emit({ kind: 'seat.invoked', actor: 'dojo', payload: p }),
        disposed: (p) => this.emit({ kind: 'seat.disposed', actor: 'dojo', payload: p }),
        outputInvalid: (p) => this.emit({ kind: 'seat.output_invalid', actor: 'dojo', payload: p }),
      },
    };
  }

  /* --------------------------- reading the log --------------------------- */

  private eventsOf<K extends TaiyiEvent['kind']>(kind: K, taskId: string): TaiyiEvent<K>[] {
    return this.o.log.read().filter((e) => e.kind === kind && (e.payload as { taskId?: string }).taskId === taskId) as unknown as TaiyiEvent<K>[];
  }

  private dispatchOf(taskId: string, attempt?: number): TaskDispatch {
    const all = this.eventsOf('s.task.dispatch', taskId);
    const hit = attempt === undefined ? all[all.length - 1] : all.find((e) => e.payload.attempt === attempt);
    if (!hit) throw new Error(`no dispatch for ${taskId}${attempt ? `#${attempt}` : ''}`);
    return hit.payload;
  }

  private rulingsOf(taskId: string, attempt: number): Ruling[] {
    return this.eventsOf('s.ruling', taskId)
      .filter((e) => e.payload.attempt === attempt)
      .map((e) => e.payload);
  }

  /** The effective exam: the first dispatch's criteria plus every upheld amendment, in order. */
  private effectiveCriteria(taskId: string): Criterion[] {
    const first = this.eventsOf('s.task.dispatch', taskId)[0];
    if (!first) throw new Error(`no dispatch for ${taskId}`);
    const amendments: ExamAmendment[] = this.eventsOf('s.amend', taskId).map((e) => e.payload);
    return applyAmendments(first.payload.criteria, amendments);
  }

  private latestOf<K extends TaiyiEvent['kind']>(kind: K, taskId: string, attempt: number): TaiyiEvent<K> {
    const hit = this.eventsOf(kind, taskId)
      .filter((e) => (e.payload as { attempt?: number }).attempt === attempt)
      .pop();
    if (!hit) throw new Error(`no ${kind} for ${taskId}#${attempt}`);
    return hit;
  }

  /* ------------------------------- writing ------------------------------- */

  private emitDispatch(d: TaskDispatch, warnings: string[] = []): void {
    // The exam is written into the executor's workspace for reading; verify re-materialises it anyway.
    materializeFixtures(this.workspaceFor(d.executor), d.fixtures);
    this.emit({ kind: 's.task.dispatch', actor: 'yin', taskId: d.taskId, payload: d });
    if (warnings.length) this.emit({ kind: 'gate.lint', actor: 'verifier', taskId: d.taskId, payload: { taskId: d.taskId, warnings } });
  }

  private taskBudget() {
    return { maxToolSteps: this.o.mode.budgets.maxToolSteps, timeoutMs: this.o.mode.budgets.seatTimeoutMs };
  }

  private nextTaskId(): string {
    return `T${this.board().tasks.length + 1}`;
  }

  private recorder(taskId: string, executor: Seat): (instanceId: string) => ToolRecorder {
    return (instanceId) => ({
      call: (callId, tool, args) => {
        this.emit({ kind: 'yang.tool.call', actor: executor, taskId, payload: { instanceId, callId, tool, args } });
      },
      result: (callId, tool, ok, output) => {
        const e = this.emit({ kind: 'yang.tool.result', actor: 'dojo', taskId, payload: { instanceId, callId, tool, ok, output } });
        return e?.seq ?? 0;
      },
    });
  }

  /* ------------------------------- actions ------------------------------- */

  private async exec(a: Action): Promise<void> {
    const env = this.env();
    const prompt = this.o.prompt;
    switch (a.do) {
      case 'invoke':
        switch (a.purpose) {
          case 'yin.plan': {
            const body = await yinPlan(env, { prompt, board: this.board(), commands: this.o.commands, examCheck });
            this.emitDispatch(newDispatch(a.taskId ?? this.nextTaskId(), body, this.taskBudget(), a.executor ?? 'yang'), lintExam(body).warnings);
            return;
          }
          case 'yang.assess':
          case 'yin.assess': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const rulings = this.rulingsOf(a.taskId, a.attempt);
            const verdict = await assessTask(env, { task, rulings });
            const round = rulings.length;
            const actor = task.executor;
            this.emit({ kind: 'gate.assess', actor, taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, round, verdict } });
            if (verdict.verdict !== 'accept') {
              this.emit({
                kind: 's.dissent',
                actor,
                taskId: a.taskId,
                payload: { taskId: a.taskId, attempt: a.attempt, round: round + 1, kind: verdict.verdict, reason: verdict.reason },
              });
            }
            return;
          }
          case 'yin.rule': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const dissent = this.latestOf('s.dissent', a.taskId, a.attempt);
            const r = await yinRule(env, { prompt, board: this.board(), task, dissent: dissent.payload });
            this.emit({ kind: 's.ruling', actor: 'yin', taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, round: dissent.payload.round, text: r.text } });
            return;
          }
          case 'yang.execute':
          case 'yin.execute': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const actor = task.executor;
            const out = await executeTask(env, {
              task,
              rulings: this.rulingsOf(a.taskId, a.attempt),
              workspace: this.workspaceFor(task.executor),
              tmpDir: this.tmpDir,
              commands: this.o.commands,
              runProcess: this.spawner,
              maxChars: this.o.toolOutputMaxChars ?? 4000,
              commandTimeoutMs: this.o.commandTimeoutMs ?? 60_000,
              recorder: this.recorder(a.taskId, actor),
            });
            if (out.kind === 'delivered') this.emit({ kind: 's.task.delivery', actor, taskId: a.taskId, payload: out.delivery });
            else if (out.kind === 'tripwire') this.emit({ kind: 's.tripwire', actor, taskId: a.taskId, payload: out.report });
            else this.emit({ kind: 'yang.exhausted', actor: 'dojo', taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, reason: out.reason } });
            return;
          }
          case 'yang.review': {
            const task = { ...this.dispatchOf(a.taskId, a.attempt), criteria: this.effectiveCriteria(a.taskId) };
            const report = this.latestOf('gate.verify', a.taskId, a.attempt).payload;
            const verdict = await reviewFailure(env, { task, rulings: this.rulingsOf(a.taskId, a.attempt), report });
            this.emit({ kind: 'gate.review', actor: task.executor, taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, verdict } });
            if (verdict.verdict === 'challenge') {
              this.emit({
                kind: 's.challenge',
                actor: task.executor,
                taskId: a.taskId,
                payload: {
                  taskId: a.taskId,
                  attempt: a.attempt,
                  criterionId: verdict.criterionId,
                  reason: verdict.reason,
                  ...(verdict.caseIndex !== undefined ? { caseIndex: verdict.caseIndex } : {}),
                  ...(verdict.proposedExpected !== undefined ? { proposedExpected: verdict.proposedExpected } : {}),
                },
              });
            }
            return;
          }
          case 'yin.adjudicate': {
            const challenge = this.latestOf('s.challenge', a.taskId, a.attempt).payload;
            const criteria = this.effectiveCriteria(a.taskId);
            const criterion = criteria.find((c) => c.id === challenge.criterionId);
            if (!criterion) throw new Error(`challenged criterion ${challenge.criterionId} is not in the exam`);
            const task = { ...this.dispatchOf(a.taskId, a.attempt), criteria };
            // a correction may fix the exam, never weaken it: checked by the gates, not by yin's judgement
            const amendCheck = (corrected: Criterion) => amendmentErrors(criterion, corrected, { criteria, fixtures: task.fixtures });
            const r = await yinAdjudicate(env, { prompt, board: this.board(), task, challenge, criterion, amendCheck });
            this.emit({
              kind: 's.amend',
              actor: 'yin',
              taskId: a.taskId,
              payload: { taskId: a.taskId, attempt: a.attempt, criterionId: challenge.criterionId, upheld: r.upheld, reason: r.reason, ...(r.criterion ? { criterion: r.criterion } : {}) },
            });
            return;
          }
          case 'yin.replan': {
            const decision = await yinReplan(env, { prompt, board: this.board(), allowed: a.allowed, redispatchable: a.redispatchable, examCheck });
            this.emit({ kind: 'yin.decision', actor: 'yin', payload: { decision } });
            return;
          }
          case 'yin.answer': {
            const draft = await yinAnswer(env, { prompt, board: this.board() });
            this.emit({ kind: 'run.answer', actor: 'dojo', payload: deriveClaims(draft, this.board()) });
            return;
          }
        }
        return;
      case 'verify': {
        const task = this.dispatchOf(a.taskId, a.attempt);
        const verifyRound = this.eventsOf('gate.verify', a.taskId).filter((e) => e.payload.attempt === a.attempt).length;
        const report = await verify({
          taskId: a.taskId,
          attempt: a.attempt,
          workspace: this.workspaceFor(task.executor),
          verifyDir: join(this.o.runDir, 'verify', `${a.taskId}-${a.attempt}${verifyRound ? `-r${verifyRound}` : ''}`),
          tmpDir: this.tmpDir,
          criteria: this.effectiveCriteria(a.taskId),
          fixtures: task.fixtures,
          inputs: this.o.inputs ?? [],
          commandAllowlist: this.o.commands,
          spawner: this.spawner,
          signal: this.controller.signal,
        });
        if (this.controller.signal.aborted) throw new AbortedError(this.abortReason ?? 'aborted');
        this.emit({ kind: 'gate.verify', actor: 'verifier', taskId: a.taskId, payload: report });
        return;
      }
      case 'dispatch': {
        const d = a.decision;
        if (d.action === 'redispatch') this.emitDispatch(buildRedispatch(this.dispatchOf(d.taskId), d, this.effectiveCriteria(d.taskId)));
        else this.emitDispatch(newDispatch(this.nextTaskId(), d.task, this.taskBudget()), lintExam(d.task).warnings);
        return;
      }
      case 'lane':
        this.emitDispatch(buildLane({ ...this.dispatchOf(a.fromTaskId, 1), criteria: this.effectiveCriteria(a.fromTaskId) }, a.taskId, a.executor));
        return;
      case 'compare':
        this.emit({ kind: 'gate.compare', actor: 'verifier', payload: compareLanes(this.board(), a.taskIds) });
        return;
      case 'end':
        if (a.outcome === 'finished') this.finish({ kind: 'run.finished', actor: 'dojo', payload: {} });
        else this.finish({ kind: 'run.failed', actor: 'dojo', payload: { reason: a.reason ?? 'failed' } });
        return;
    }
  }
}
