import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  isSLine,
  isTerminal,
  type Criterion,
  type EventDraft,
  type ExamAmendment,
  type Fixture,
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
  /** Programs the executor may run with run_command. May be empty: an executor that only reads and writes files. */
  commands: readonly string[];
  /**
   * Programs the hand may run for command checks, and that yin's check menu offers. Defaults to
   * `commands`. Separate so that an application can forbid the executor to run code while the
   * verifier still runs its deterministic exam scripts.
   */
  verifyCommands?: readonly string[];
  /** Background the application supplies for the whole run; shown to both seats, never part of the prompt. */
  context?: string;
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
        ...this.ctx(),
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

  /** Rulings given during this attempt only: they number the dissent rounds of the attempt. */
  private attemptRulingsOf(taskId: string, attempt: number): Ruling[] {
    return this.eventsOf('s.ruling', taskId)
      .filter((e) => e.payload.attempt === attempt)
      .map((e) => e.payload);
  }

  /** dual-execute: the lane a task's exam was copied from. */
  private readonly laneOrigin = new Map<string, string>();

  /**
   * Every final ruling in force for a task, oldest first: those of earlier attempts, and for a lane
   * those given on the lane its exam was copied from. A ruling clarifies the task; a retry or another
   * executor on the same exam must not lose it.
   */
  private effectiveRulingsOf(taskId: string): Ruling[] {
    const ids = new Set<string>([taskId]);
    for (let t = this.laneOrigin.get(taskId); t && !ids.has(t); t = this.laneOrigin.get(t)) ids.add(t);
    return this.o.log
      .read()
      .filter((e): e is TaiyiEvent<'s.ruling'> => e.kind === 's.ruling' && ids.has(e.payload.taskId))
      .map((e) => e.payload);
  }

  private verifyCommands(): readonly string[] {
    return this.o.verifyCommands ?? this.o.commands;
  }

  private ctx(): { context?: string } {
    return this.o.context ? { context: this.o.context } : {};
  }

  /** The sealed part of a task's exam, with upheld amendments applied. Empty when yin sealed nothing. */
  private sealedOf(taskId: string): { criteria: Criterion[]; fixtures: Fixture[] } {
    const e = this.eventsOf('exam.sealed', taskId).pop();
    if (!e) return { criteria: [], fixtures: [] };
    const amendments: ExamAmendment[] = this.eventsOf('s.amend', taskId).map((x) => x.payload);
    return { criteria: applyAmendments(e.payload.criteria, amendments), fixtures: e.payload.fixtures };
  }

  /** Record the sealed exam. It is appended before the dispatch, so it is fixed before any work starts. */
  private emitSealed(taskId: string, sealed: { criteria: readonly Criterion[]; fixtures: readonly Fixture[] }, actor: 'yin' | 'dojo' = 'yin'): void {
    if (!sealed.criteria.length && !sealed.fixtures.length) return;
    this.emit({ kind: 'exam.sealed', actor, taskId, payload: { taskId, criteria: [...sealed.criteria], fixtures: [...sealed.fixtures] } });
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
    // Every attempt starts from the user's real inputs (an earlier attempt may have emptied or
    // rewritten them), then the open exam files on top, for reading; verify re-materialises both anyway.
    const ws = this.workspaceFor(d.executor);
    materializeFixtures(ws, this.o.inputs ?? []);
    materializeFixtures(ws, d.fixtures);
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
            const body = await yinPlan(env, { prompt, board: this.board(), commands: this.verifyCommands(), examCheck, ...this.ctx() });
            const taskId = a.taskId ?? this.nextTaskId();
            this.emitSealed(taskId, body.sealed);
            this.emitDispatch(newDispatch(taskId, body, this.taskBudget(), a.executor ?? 'yang'), lintExam(body).warnings);
            return;
          }
          case 'yang.assess':
          case 'yin.assess': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const verdict = await assessTask(env, { task, rulings: this.effectiveRulingsOf(a.taskId), ...this.ctx() });
            const round = this.attemptRulingsOf(a.taskId, a.attempt).length;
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
            const r = await yinRule(env, { prompt, board: this.board(), task, dissent: dissent.payload, ...this.ctx() });
            this.emit({ kind: 's.ruling', actor: 'yin', taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, round: dissent.payload.round, text: r.text } });
            return;
          }
          case 'yang.execute':
          case 'yin.execute': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const actor = task.executor;
            const out = await executeTask(env, {
              task,
              rulings: this.effectiveRulingsOf(a.taskId),
              ...this.ctx(),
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
            // The reviewing executor sees the open exam and only those sealed checks that failed:
            // enough to appeal a wrong one, nothing about the sealed checks it passed.
            const full = this.latestOf('gate.verify', a.taskId, a.attempt).payload;
            const sealed = this.sealedOf(a.taskId).criteria;
            const failed = new Set(full.results.filter((r) => r.status === 'fail' || r.status === 'error').map((r) => r.criterionId));
            const disclosedCriteria = sealed.filter((c) => failed.has(c.id));
            const hidden = new Set(sealed.filter((c) => !failed.has(c.id)).map((c) => c.id));
            const report = { ...full, results: full.results.filter((r) => !hidden.has(r.criterionId)) };
            const task = { ...this.dispatchOf(a.taskId, a.attempt), criteria: [...this.effectiveCriteria(a.taskId), ...disclosedCriteria] };
            const verdict = await reviewFailure(env, {
              task,
              rulings: this.effectiveRulingsOf(a.taskId),
              report,
              disclosed: disclosedCriteria.map((c) => c.id),
              ...this.ctx(),
            });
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
            const sealed = this.sealedOf(a.taskId);
            const criterion = [...criteria, ...sealed.criteria].find((c) => c.id === challenge.criterionId);
            if (!criterion) throw new Error(`challenged criterion ${challenge.criterionId} is not in the exam`);
            const task = { ...this.dispatchOf(a.taskId, a.attempt), criteria };
            // a correction may fix the exam, never weaken it: checked by the gates, not by yin's judgement
            const amendCheck = (corrected: Criterion) => amendmentErrors(criterion, corrected, { criteria, fixtures: task.fixtures, sealed });
            const r = await yinAdjudicate(env, { prompt, board: this.board(), task, challenge, criterion, amendCheck, ...this.ctx() });
            this.emit({
              kind: 's.amend',
              actor: 'yin',
              taskId: a.taskId,
              payload: { taskId: a.taskId, attempt: a.attempt, criterionId: challenge.criterionId, upheld: r.upheld, reason: r.reason, ...(r.criterion ? { criterion: r.criterion } : {}) },
            });
            return;
          }
          case 'yin.replan': {
            const decision = await yinReplan(env, { prompt, board: this.board(), allowed: a.allowed, redispatchable: a.redispatchable, examCheck, ...this.ctx() });
            this.emit({ kind: 'yin.decision', actor: 'yin', payload: { decision } });
            return;
          }
          case 'yin.answer': {
            const draft = await yinAnswer(env, { prompt, board: this.board(), ...this.ctx() });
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
          // the hand checks the whole exam: open and sealed
          criteria: [...this.effectiveCriteria(a.taskId), ...this.sealedOf(a.taskId).criteria],
          fixtures: [...task.fixtures, ...this.sealedOf(a.taskId).fixtures],
          inputs: this.o.inputs ?? [],
          commandAllowlist: this.verifyCommands(),
          spawner: this.spawner,
          signal: this.controller.signal,
        });
        if (this.controller.signal.aborted) throw new AbortedError(this.abortReason ?? 'aborted');
        this.emit({ kind: 'gate.verify', actor: 'verifier', taskId: a.taskId, payload: report });
        return;
      }
      case 'dispatch': {
        const d = a.decision;
        // a redispatch keeps the task id, so it keeps the sealed exam recorded for it
        if (d.action === 'redispatch') this.emitDispatch(buildRedispatch(this.dispatchOf(d.taskId), d, this.effectiveCriteria(d.taskId)));
        else {
          const taskId = this.nextTaskId();
          this.emitSealed(taskId, d.task.sealed);
          this.emitDispatch(newDispatch(taskId, d.task, this.taskBudget()), lintExam(d.task).warnings);
        }
        return;
      }
      case 'lane':
        // the other lane gets the same exam, sealed part included (recorded by the dojo, copied
        // mechanically), and the rulings already given on it
        this.laneOrigin.set(a.taskId, a.fromTaskId);
        this.emitSealed(a.taskId, this.sealedOf(a.fromTaskId), 'dojo');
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
