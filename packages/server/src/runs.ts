import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { FrozenEventLog, JsonlEventLog, loadRun, newRunId, projectBoard, type Board, type EventLog } from '@taiyi/dojo';
import { Runner, createMode, type Budgets, type Mode, type ModeId } from '@taiyi/modes';
import { buildSeatModels, type ChatModel } from '@taiyi/seats';
import type { InputFile, Seat } from '@taiyi/protocol';
import { configSnapshot, type TaiyiConfig } from './config';

export const RUN_ID = /^[a-z0-9]{1,20}-[a-f0-9]{8}$/;

export interface RunSummary {
  runId: string;
  prompt: string;
  status: Board['status'];
  startedAt: string;
}

/** Per-run options. Every one is optional and falls back to the config. */
export interface StartOptions {
  mode?: ModeId;
  inputs?: InputFile[];
  /** overrides for this run only, merged over the configured budgets */
  budgets?: Partial<Budgets>;
  /** a ready-made mode (an application's own); takes precedence over `mode` and `budgets` */
  modeInstance?: Mode<unknown>;
  /** programs the executor may run; [] forbids running code */
  commands?: readonly string[];
  /** programs the verifier may run for command checks; defaults to `commands` */
  verifyCommands?: readonly string[];
  /** background for both seats, recorded in run.started apart from the prompt */
  context?: string;
}

export interface StartedRun {
  runId: string;
  done: Promise<Board>;
  log: EventLog;
  /** the run directory: events.jsonl, workspaces, verify copies */
  runDir: string;
  /** the workspace an executing seat works in, e.g. to read its output once runVerdict(board).verified */
  workspaceFor: (seat: Seat) => string;
}

/** Owns live runs and finds finished ones on disk. */
export class RunManager {
  private readonly active = new Map<string, { runner: Runner<unknown>; done: Promise<Board> }>();

  constructor(
    readonly cfg: TaiyiConfig,
    private readonly makeModels: (mode: ModeId) => Record<Seat, ChatModel> = () => buildSeatModels(cfg.seats),
  ) {}

  private runsDir(): string {
    return join(this.cfg.dataDir, 'runs');
  }

  start(prompt: string, opts: StartOptions = {}): StartedRun {
    const runId = newRunId();
    const runDir = join(this.runsDir(), runId);
    const log = new JsonlEventLog(runDir, runId);
    const modeId = opts.mode ?? this.cfg.mode.id;
    const budgets: Budgets = { ...this.cfg.mode.budgets, ...opts.budgets };
    const mode = opts.modeInstance ?? createMode(modeId, budgets);
    const commands = opts.commands ?? this.cfg.yang.commands;
    const verifyCommands = opts.verifyCommands ?? this.cfg.verifier.commands;
    // the snapshot records what this run really used, overrides included
    const base = configSnapshot(this.cfg);
    const snapshot = {
      ...base,
      mode: { id: mode.id, budgets: mode.budgets },
      yang: { ...this.cfg.yang, commands: [...commands] },
      ...(verifyCommands ? { verifier: { commands: [...verifyCommands] } } : {}),
    };
    const runner = new Runner({
      prompt,
      log,
      mode,
      models: this.makeModels(modeId),
      runDir,
      commands,
      ...(verifyCommands ? { verifyCommands } : {}),
      ...(opts.context?.trim() ? { context: opts.context } : {}),
      toolOutputMaxChars: this.cfg.yang.toolOutputMaxChars,
      commandTimeoutMs: this.cfg.yang.commandTimeoutMs,
      temperature: {
        ...(this.cfg.seats.yin.temperature !== undefined ? { yin: this.cfg.seats.yin.temperature } : {}),
        ...(this.cfg.seats.yang.temperature !== undefined ? { yang: this.cfg.seats.yang.temperature } : {}),
      },
      configSnapshot: snapshot,
      ...(opts.inputs?.length ? { inputs: opts.inputs } : {}),
    }) as Runner<unknown>;
    const done = runner.run().finally(() => this.active.delete(runId));
    this.active.set(runId, { runner, done });
    return { runId, done, log, runDir, workspaceFor: (seat) => runner.workspaceFor(seat) };
  }

  getLog(runId: string): EventLog | undefined {
    if (!RUN_ID.test(runId)) return undefined;
    const live = this.active.get(runId);
    if (live) return live.runner.log;
    const dir = join(this.runsDir(), runId);
    if (!existsSync(join(dir, 'events.jsonl'))) return undefined;
    const { events } = loadRun(dir);
    return new FrozenEventLog(runId, events);
  }

  abort(runId: string, reason = 'aborted by user'): boolean {
    const live = this.active.get(runId);
    if (!live) return false;
    live.runner.abort(reason);
    return true;
  }

  isLive(runId: string): boolean {
    return this.active.has(runId);
  }

  list(): RunSummary[] {
    const dir = this.runsDir();
    if (!existsSync(dir)) return [];
    const out: RunSummary[] = [];
    for (const runId of readdirSync(dir).filter((d) => RUN_ID.test(d)).sort().reverse()) {
      try {
        const log = this.getLog(runId);
        if (!log) continue;
        const events = log.read();
        const board = projectBoard(events);
        out.push({ runId, prompt: board.prompt, status: board.status, startedAt: events[0]?.ts ?? '' });
      } catch {
        // a corrupt run must not hide the others
      }
    }
    return out;
  }
}
