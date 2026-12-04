import type { Answer, Comparison, Criterion, Dissent, ReviewVerdict, Seat, TaiyiEvent, VerifyReport } from '@taiyi/protocol';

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
  /** latest verification of this attempt (a re-verify after an amendment replaces it) */
  verify?: VerifyReport;
  verifySeq?: number;
  /** every verification of this attempt, oldest first */
  verifyHistory: { seq: number; passed: boolean }[];
  review?: ReviewVerdict;
  challenges: { criterionId: string; reason: string; upheld?: boolean; ruling?: string }[];
  /** seq numbers of yang.tool.result events recorded during this attempt */
  evidence: number[];
  /** evidence pointers yang cited in its delivery */
  citedEvidence?: number[];
}

export interface BoardTask {
  taskId: string;
  executor: Seat;
  goal: string;
  /** the effective exam: dispatched criteria with upheld amendments applied */
  criteria: Criterion[];
  /** the effective sealed criteria: recorded by yin before the dispatch, never sent to the executor */
  sealed: Criterion[];
  /** ids of criteria that were corrected after a challenge */
  amended: string[];
  lintWarnings: string[];
  attempts: BoardAttempt[];
}

export type BoardStatus = 'running' | 'finished' | 'failed' | 'aborted';

export interface Board {
  runId: string;
  prompt: string;
  inputs: { path: string; bytes: number }[];
  status: BoardStatus;
  failure?: string;
  tasks: BoardTask[];
  used: { tasks: number; redispatch: Record<string, number>; challenges: Record<string, number> };
  decisions: { seq: number; action: string; detail?: string }[];
  comparison?: Comparison;
  answer?: Answer;
  lastSeq: number;
  /** sealed criteria recorded for a task that has not been dispatched yet */
  pendingSealed: Record<string, Criterion[]>;
}

export function emptyBoard(): Board {
  return { runId: '', prompt: '', inputs: [], status: 'running', tasks: [], used: { tasks: 0, redispatch: {}, challenges: {} }, decisions: [], lastSeq: 0, pendingSealed: {} };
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
      b.inputs = e.payload.inputs;
      break;
    case 'exam.sealed': {
      const t = b.tasks.find((x) => x.taskId === e.payload.taskId);
      if (t) t.sealed = e.payload.criteria;
      else b.pendingSealed[e.payload.taskId] = e.payload.criteria;
      break;
    }
    case 's.task.dispatch': {
      const p = e.payload;
      let t = b.tasks.find((x) => x.taskId === p.taskId);
      if (!t) {
        const sealed = b.pendingSealed[p.taskId] ?? [];
        delete b.pendingSealed[p.taskId];
        t = { taskId: p.taskId, executor: p.executor, goal: p.goal, criteria: p.criteria, sealed, amended: [], lintWarnings: [], attempts: [] };
        b.tasks.push(t);
      } else {
        t.criteria = p.criteria; // a redispatch carries the effective exam
      }
      t.attempts.push({
        attempt: p.attempt,
        dispatchSeq: e.seq,
        lesson: p.lesson,
        outcome: 'pending',
        dissents: [],
        verifyHistory: [],
        challenges: [],
        evidence: [],
      });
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
        a.verifyHistory.push({ seq: e.seq, passed: e.payload.passed });
      }
      break;
    }
    case 'gate.review': {
      const a = latest(b, e.payload.taskId);
      if (a) a.review = e.payload.verdict;
      break;
    }
    case 's.challenge': {
      const a = latest(b, e.payload.taskId);
      a?.challenges.push({ criterionId: e.payload.criterionId, reason: e.payload.reason });
      b.used.challenges[e.payload.taskId] = (b.used.challenges[e.payload.taskId] ?? 0) + 1;
      break;
    }
    case 's.amend': {
      const p = e.payload;
      const t = b.tasks.find((x) => x.taskId === p.taskId);
      const a = latest(b, p.taskId);
      const ch = a?.challenges.find((x) => x.criterionId === p.criterionId && x.upheld === undefined);
      if (ch) {
        ch.upheld = p.upheld;
        ch.ruling = p.reason;
      }
      if (t && p.upheld && p.criterion) {
        t.criteria = t.criteria.map((c) => (c.id === p.criterionId ? p.criterion! : c));
        t.sealed = t.sealed.map((c) => (c.id === p.criterionId ? p.criterion! : c));
        if (!t.amended.includes(p.criterionId)) t.amended.push(p.criterionId);
      }
      break;
    }
    case 'gate.lint': {
      const t = b.tasks.find((x) => x.taskId === e.payload.taskId);
      if (t) t.lintWarnings.push(...e.payload.warnings);
      break;
    }
    case 'gate.compare':
      b.comparison = e.payload;
      break;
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
