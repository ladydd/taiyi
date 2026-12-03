import type { Answer, Criterion, Dissent, TaiyiEvent, VerifyReport } from '@taiyi/protocol';

/*
 * The battle board: yin's explicit picture of the situation.
 * It is a pure projection of the event stream. It records yang's tool results only as
 * evidence pointers (seq numbers) and never reads their content.
 */

export type AttemptOutcome = 'pending' | 'delivered' | 'exhausted' | 'tripwire' | 'aborted';

export interface BoardAttempt {
  attempt: number;
  dispatchSeq: number;
  lesson: string | null;
  outcome: AttemptOutcome;
  dissents: { round: number; kind: Dissent['kind']; reason: string; ruling?: string }[];
  claim?: string;
  artifacts?: string[];
  observation?: string | null;
  inference?: string | null;
  suggestion?: string | null;
  tripwire?: { id: string; observation: string };
  exhausted?: 'steps' | 'timeout';
  verify?: VerifyReport;
  verifySeq?: number;
  /** seq numbers of yang.tool.result events recorded during this attempt */
  evidence: number[];
  /** evidence pointers yang cited in its delivery */
  citedEvidence?: number[];
}

export interface BoardTask {
  taskId: string;
  goal: string;
  criteria: Criterion[];
  attempts: BoardAttempt[];
}

export type BoardStatus = 'running' | 'finished' | 'failed' | 'aborted';

export interface Board {
  runId: string;
  prompt: string;
  status: BoardStatus;
  failure?: string;
  tasks: BoardTask[];
  used: { tasks: number; redispatch: Record<string, number> };
  decisions: { seq: number; action: string; detail?: string }[];
  answer?: Answer;
  lastSeq: number;
}

export function emptyBoard(): Board {
  return { runId: '', prompt: '', status: 'running', tasks: [], used: { tasks: 0, redispatch: {} }, decisions: [], lastSeq: 0 };
}

function latest(board: Board, taskId: string | undefined): BoardAttempt | undefined {
  if (!taskId) return undefined;
  const t = board.tasks.find((x) => x.taskId === taskId);
  return t?.attempts[t.attempts.length - 1];
}

/** Pure reducer. Returns a new board; never mutates its input. */
export function reduceBoard(prev: Board, e: TaiyiEvent): Board {
  const b: Board = structuredClone(prev);
  b.lastSeq = e.seq;
  switch (e.kind) {
    case 'run.started':
      b.runId = e.runId;
      b.prompt = e.payload.prompt;
      break;
    case 's.task.dispatch': {
      const p = e.payload;
      let t = b.tasks.find((x) => x.taskId === p.taskId);
      if (!t) {
        t = { taskId: p.taskId, goal: p.goal, criteria: p.criteria, attempts: [] };
        b.tasks.push(t);
      }
      t.attempts.push({ attempt: p.attempt, dispatchSeq: e.seq, lesson: p.lesson, outcome: 'pending', dissents: [], evidence: [] });
      b.used.tasks = b.tasks.length;
      b.used.redispatch[p.taskId] = t.attempts.length - 1;
      break;
    }
    case 's.dissent': {
      const a = latest(b, e.payload.taskId);
      a?.dissents.push({ round: e.payload.round, kind: e.payload.kind, reason: e.payload.reason });
      break;
    }
    case 's.ruling': {
      const a = latest(b, e.payload.taskId);
      const d = a?.dissents.find((x) => x.round === e.payload.round);
      if (d) d.ruling = e.payload.text;
      break;
    }
    case 'yang.tool.result': {
      latest(b, e.taskId)?.evidence.push(e.seq);
      break;
    }
    case 's.task.delivery': {
      const a = latest(b, e.payload.taskId);
      if (a) {
        a.outcome = 'delivered';
        a.claim = e.payload.summary;
        a.artifacts = e.payload.artifacts;
        a.citedEvidence = e.payload.evidence;
        a.observation = e.payload.notes.observation;
        a.inference = e.payload.notes.inference;
        a.suggestion = e.payload.notes.suggestion;
      }
      break;
    }
    case 's.tripwire': {
      const a = latest(b, e.payload.taskId);
      if (a) {
        a.outcome = 'tripwire';
        a.tripwire = { id: e.payload.tripwireId, observation: e.payload.observation };
      }
      break;
    }
    case 'yang.exhausted': {
      const a = latest(b, e.payload.taskId);
      if (a) {
        a.outcome = 'exhausted';
        a.exhausted = e.payload.reason;
      }
      break;
    }
    case 'gate.verify': {
      const a = latest(b, e.payload.taskId);
      if (a) {
        a.verify = e.payload;
        a.verifySeq = e.seq;
      }
      break;
    }
    case 'yin.decision': {
      const d = e.payload.decision;
      const detail =
        d.action === 'redispatch' ? `${d.taskId}: ${d.lesson}` : d.action === 'abandon' ? d.reason : d.action === 'dispatch' ? d.task.goal : undefined;
      b.decisions.push({ seq: e.seq, action: d.action, ...(detail ? { detail } : {}) });
      break;
    }
    case 's.abort':
      for (const t of b.tasks) {
        const a = t.attempts[t.attempts.length - 1];
        if (a && a.outcome === 'pending') a.outcome = 'aborted';
      }
      break;
    case 'run.answer':
      b.answer = e.payload;
      break;
    case 'run.finished':
      b.status = 'finished';
      break;
    case 'run.failed':
      b.status = 'failed';
      b.failure = e.payload.reason;
      break;
    case 'run.aborted':
      b.status = 'aborted';
      b.failure = e.payload.reason;
      break;
    default:
      break;
  }
  return b;
}

export function projectBoard(events: readonly TaiyiEvent[]): Board {
  return events.reduce(reduceBoard, emptyBoard());
}
