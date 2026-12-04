import type { Board, BoardTask } from '@taiyi/dojo/board';
import type { Criterion, Seat, TaiyiEvent, VerifyReport } from '@taiyi/protocol';

/*
 * What the two application consoles read from a run's event stream. Pure functions over events, so
 * a recording and a live run look the same.
 */

export interface AttemptView {
  taskId: string;
  attempt: number;
  executor: Seat;
  /** the executor's own words at delivery: a claim, never evidence */
  claim?: string;
  verify?: VerifyReport;
  /** the executor's workspace at the end of this attempt, as far as the log shows: path -> content it wrote */
  files: Record<string, string>;
}

export function attemptsOf(events: readonly TaiyiEvent[]): AttemptView[] {
  const out: AttemptView[] = [];
  const workspaces = new Map<Seat, Record<string, string>>();
  let cur: AttemptView | undefined;
  for (const e of events) {
    if (e.kind === 's.task.dispatch') {
      const ws = workspaces.get(e.payload.executor) ?? {};
      workspaces.set(e.payload.executor, ws);
      cur = { taskId: e.payload.taskId, attempt: e.payload.attempt, executor: e.payload.executor, files: { ...ws } };
      out.push(cur);
    } else if (e.kind === 'yang.tool.call' && cur && e.payload.tool === 'write_file') {
      const a = e.payload.args as { path?: unknown; content?: unknown };
      if (typeof a?.path === 'string' && typeof a.content === 'string') {
        const path = a.path.replace(/\\/g, '/').replace(/^\.\//, '');
        cur.files[path] = a.content;
        workspaces.get(cur.executor)![path] = a.content;
      }
    } else if (e.kind === 's.task.delivery' && cur) {
      cur.claim = e.payload.summary;
    } else if (e.kind === 'gate.verify' && cur && e.payload.taskId === cur.taskId) {
      cur.verify = e.payload;
    }
  }
  return out;
}

/** Every criterion of a task, open and sealed, in exam order. */
export function examOf(task: BoardTask | undefined): { c: Criterion; sealed: boolean }[] {
  if (!task) return [];
  return [...task.criteria.map((c) => ({ c, sealed: false })), ...task.sealed.map((c) => ({ c, sealed: true }))];
}

/**
 * The skeleton's verdict, computed the way @taiyi/modes' runVerdict computes it (a parity test keeps
 * them equal): the run finished and every task's latest attempt passed with at least one real pass.
 */
export function verdictOf(board: Board): { verified: boolean; taskId: string | null; executor: Seat | null; failed: string[] } {
  const latest = (t: BoardTask) => t.attempts[t.attempts.length - 1]?.verify;
  const ok = (t: BoardTask) => {
    const v = latest(t);
    return v?.passed === true && v.results.some((r) => r.status === 'pass');
  };
  const failed = board.tasks.flatMap((t) => (latest(t)?.results ?? []).filter((r) => r.status === 'fail' || r.status === 'error').map((r) => `${t.taskId}:${r.criterionId}`));
  if (board.status !== 'finished') return { verified: false, taskId: null, executor: null, failed };
  if (board.comparison) {
    const lanes = board.comparison.lanes.map((l) => board.tasks.find((t) => t.taskId === l.taskId)).filter((t): t is BoardTask => !!t);
    const w = board.comparison.winner ? lanes.find((t) => t.taskId === board.comparison!.winner) : lanes.find(ok);
    return w && ok(w) ? { verified: true, taskId: w.taskId, executor: w.executor, failed: [] } : { verified: false, taskId: null, executor: null, failed };
  }
  const last = board.tasks[board.tasks.length - 1];
  return last && board.tasks.every(ok) ? { verified: true, taskId: last.taskId, executor: last.executor, failed: [] } : { verified: false, taskId: null, executor: null, failed };
}

export const MARK: Record<string, string> = { pass: '✅', fail: '❌', error: '❌', unverifiable: '⚪' };
