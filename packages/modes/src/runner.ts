import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  isSLine,
  isTerminal,
  type EventDraft,
  type Ruling,
  type Seat,
  type TaiyiEvent,
  type TaskDispatch,
} from '@taiyi/protocol';
import { projectBoard, type Board, type EventLog } from '@taiyi/dojo';
import { materializeFixtures, nodeSpawner, verify, type Spawner } from '@taiyi/gates';
import {
  yangAssess,
  yangExecute,
  yinAnswer,
  yinPlan,
  yinReplan,
  yinRule,
  type SeatEnv,
  type ToolRecorder,
} from '@taiyi/seats';
import { buildRedispatch, deriveClaims, newDispatch } from './claims';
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
  /** Run directory: workspace/, verify/, tmp/ live here. */
  runDir: string;
  commands: readonly string[];
  toolOutputMaxChars?: number;
  commandTimeoutMs?: number;
  temperature?: Partial<Record<Seat, number>>;
  spawner?: Spawner;
  /** Config snapshot recorded in run.started. Must not contain secrets. */
  configSnapshot?: Record<string, unknown>;
}

export class AbortedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'AbortedError';
  }
}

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
    mkdirSync(this.workspace, { recursive: true });
    mkdirSync(this.tmpDir, { recursive: true });
  }

  get log(): EventLog {
    return this.o.log;
  }

  board(): Board {
    return projectBoard(this.o.log.read());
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
      payload: { prompt: this.o.prompt, modeId: this.o.mode.id, config: this.o.configSnapshot ?? {} },
    });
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

  private dispatchOf(taskId: string, attempt?: number): TaskDispatch {
    const all = this.o.log.read().filter((e): e is TaiyiEvent<'s.task.dispatch'> => e.kind === 's.task.dispatch' && e.payload.taskId === taskId);
    const hit = attempt === undefined ? all[all.length - 1] : all.find((e) => e.payload.attempt === attempt);
    if (!hit) throw new Error(`no dispatch for ${taskId}${attempt ? `#${attempt}` : ''}`);
    return hit.payload;
  }

  private rulingsOf(taskId: string, attempt: number): Ruling[] {
    return this.o.log
      .read()
      .filter((e): e is TaiyiEvent<'s.ruling'> => e.kind === 's.ruling' && e.payload.taskId === taskId && e.payload.attempt === attempt)
      .map((e) => e.payload);
  }

  private emitDispatch(d: TaskDispatch): void {
    // The exam is written into yang's workspace for reading; verify re-materialises it anyway.
    materializeFixtures(this.workspace, d.fixtures);
    this.emit({ kind: 's.task.dispatch', actor: 'yin', taskId: d.taskId, payload: d });
  }

  private taskBudget() {
    return { maxToolSteps: this.o.mode.budgets.maxToolSteps, timeoutMs: this.o.mode.budgets.seatTimeoutMs };
  }

  private nextTaskId(): string {
    return `T${this.board().tasks.length + 1}`;
  }

  private recorder(taskId: string): (instanceId: string) => ToolRecorder {
    return (instanceId) => ({
      call: (callId, tool, args) => {
        this.emit({ kind: 'yang.tool.call', actor: 'yang', taskId, payload: { instanceId, callId, tool, args } });
      },
      result: (callId, tool, ok, output) => {
        const e = this.emit({ kind: 'yang.tool.result', actor: 'dojo', taskId, payload: { instanceId, callId, tool, ok, output } });
        return e?.seq ?? 0;
      },
    });
  }

  private async exec(a: Action): Promise<void> {
    const env = this.env();
    const prompt = this.o.prompt;
    switch (a.do) {
      case 'invoke':
        switch (a.purpose) {
          case 'yin.plan': {
            const body = await yinPlan(env, { prompt, board: this.board(), commands: this.o.commands });
            this.emitDispatch(newDispatch(this.nextTaskId(), body, this.taskBudget()));
            return;
          }
          case 'yang.assess': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const rulings = this.rulingsOf(a.taskId, a.attempt);
            const verdict = await yangAssess(env, { task, rulings });
            const round = rulings.length;
            this.emit({ kind: 'gate.assess', actor: 'yang', taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, round, verdict } });
            if (verdict.verdict !== 'accept') {
              this.emit({
                kind: 's.dissent',
                actor: 'yang',
                taskId: a.taskId,
                payload: { taskId: a.taskId, attempt: a.attempt, round: round + 1, kind: verdict.verdict, reason: verdict.reason },
              });
            }
            return;
          }
          case 'yin.rule': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const dissent = [...this.o.log.read()]
              .reverse()
              .find((e): e is TaiyiEvent<'s.dissent'> => e.kind === 's.dissent' && e.payload.taskId === a.taskId && e.payload.attempt === a.attempt);
            if (!dissent) throw new Error(`no dissent to rule on for ${a.taskId}#${a.attempt}`);
            const r = await yinRule(env, { prompt, board: this.board(), task, dissent: dissent.payload });
            this.emit({ kind: 's.ruling', actor: 'yin', taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, round: dissent.payload.round, text: r.text } });
            return;
          }
          case 'yang.execute': {
            const task = this.dispatchOf(a.taskId, a.attempt);
            const out = await yangExecute(env, {
              task,
              rulings: this.rulingsOf(a.taskId, a.attempt),
              workspace: this.workspace,
              tmpDir: this.tmpDir,
              commands: this.o.commands,
              runProcess: this.spawner,
              maxChars: this.o.toolOutputMaxChars ?? 4000,
              commandTimeoutMs: this.o.commandTimeoutMs ?? 60_000,
              recorder: this.recorder(a.taskId),
            });
            if (out.kind === 'delivered') this.emit({ kind: 's.task.delivery', actor: 'yang', taskId: a.taskId, payload: out.delivery });
            else if (out.kind === 'tripwire') this.emit({ kind: 's.tripwire', actor: 'yang', taskId: a.taskId, payload: out.report });
            else this.emit({ kind: 'yang.exhausted', actor: 'dojo', taskId: a.taskId, payload: { taskId: a.taskId, attempt: a.attempt, reason: out.reason } });
            return;
          }
          case 'yin.replan': {
            const decision = await yinReplan(env, { prompt, board: this.board(), allowed: a.allowed, redispatchable: a.redispatchable });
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
        const report = await verify({
          taskId: a.taskId,
          attempt: a.attempt,
          workspace: this.workspace,
          verifyDir: join(this.o.runDir, 'verify', `${a.taskId}-${a.attempt}`),
          tmpDir: this.tmpDir,
          criteria: task.criteria,
          fixtures: task.fixtures,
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
        if (d.action === 'redispatch') this.emitDispatch(buildRedispatch(this.dispatchOf(d.taskId), d));
        else this.emitDispatch(newDispatch(this.nextTaskId(), d.task, this.taskBudget()));
        return;
      }
      case 'end':
        if (a.outcome === 'finished') this.finish({ kind: 'run.finished', actor: 'dojo', payload: {} });
        else this.finish({ kind: 'run.failed', actor: 'dojo', payload: { reason: a.reason ?? 'failed' } });
        return;
    }
  }
}
