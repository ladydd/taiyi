import type { SLineKind, Seat, TaiyiEvent } from '@taiyi/protocol';
import { DEFAULT_BUDGETS, assessOf, executeOf, type Action, type Budgets, type Mode } from './types';

/*
 * Mode 2: both seats execute the same exam; the hand compares them.
 *
 *   PLANNING ─dispatch T1-yang→ lane yang: ASSESSING → (RULING) → EXECUTING → VERIFYING
 *            ─lane T1-yin→      lane yin:  ASSESSING → (RULING) → EXECUTING → VERIFYING
 *            → COMPARING ─gate.compare→ ANSWERING ─answer→ DONE
 *
 * The gates still apply on every lane: each executor assesses the task (the mouth) and every
 * delivery is verified (the hand). The comparison is by verification results, not by persuasion.
 * No redispatch and no challenges here: the question is "who solves this exam better".
 */

export type DualPhase = 'PLANNING' | 'ASSESSING' | 'RULING' | 'EXECUTING' | 'VERIFYING' | 'LANE' | 'COMPARING' | 'ANSWERING' | 'DONE' | 'FAILED' | 'ABORTED';

export const LANES: readonly { taskId: string; executor: Seat }[] = [
  { taskId: 'T1-yang', executor: 'yang' },
  { taskId: 'T1-yin', executor: 'yin' },
];

export interface DualState {
  phase: DualPhase;
  lane: number;
  taskId?: string;
  attempt?: number;
  executor?: Seat;
}

const ALLOWED: Record<DualPhase, readonly SLineKind[]> = {
  PLANNING: ['s.task.dispatch'],
  ASSESSING: ['s.dissent'],
  RULING: ['s.ruling'],
  EXECUTING: ['s.task.delivery', 's.tripwire'],
  VERIFYING: [],
  LANE: ['s.task.dispatch'],
  COMPARING: [],
  ANSWERING: [],
  DONE: [],
  FAILED: [],
  ABORTED: [],
};
const TERMINAL: ReadonlySet<DualPhase> = new Set(['DONE', 'FAILED', 'ABORTED']);

export function dualExecute(budgets: Budgets = DEFAULT_BUDGETS): Mode<DualState> {
  const cur = (s: DualState) => ({ taskId: s.taskId!, attempt: s.attempt! });
  return {
    id: 'dual-execute',
    budgets,
    init: () => ({ state: { phase: 'PLANNING', lane: 0 }, actions: [{ do: 'invoke', purpose: 'yin.plan', taskId: LANES[0]!.taskId, executor: LANES[0]!.executor }] }),
    allowed: (s) => new Set<SLineKind>(TERMINAL.has(s.phase) ? [] : [...ALLOWED[s.phase], 's.abort']),
    describe: (s) => (s.taskId ? `${s.phase} ${s.taskId}` : s.phase),
    isTerminal: (s) => TERMINAL.has(s.phase),

    next(s, e: TaiyiEvent) {
      if (TERMINAL.has(s.phase)) return { state: s, actions: [] };
      switch (e.kind) {
        case 's.abort':
        case 'run.aborted':
          return { state: { ...s, phase: 'ABORTED' }, actions: [] };
        case 'run.failed':
          return { state: { ...s, phase: 'FAILED' }, actions: [] };
        case 'run.finished':
          return { state: { ...s, phase: 'DONE' }, actions: [] };

        case 's.task.dispatch': {
          if (s.phase !== 'PLANNING' && s.phase !== 'LANE') break;
          const n: DualState = { ...s, phase: 'ASSESSING', taskId: e.payload.taskId, attempt: e.payload.attempt, executor: e.payload.executor };
          return { state: n, actions: [{ do: 'invoke', purpose: assessOf(n.executor!), ...cur(n) }] };
        }
        case 'gate.assess':
          if (s.phase !== 'ASSESSING') break;
          if (e.payload.verdict.verdict === 'accept') return { state: { ...s, phase: 'EXECUTING' }, actions: [{ do: 'invoke', purpose: executeOf(s.executor!), ...cur(s) }] };
          return { state: s, actions: [] };
        case 's.dissent':
          if (s.phase !== 'ASSESSING') break;
          return { state: { ...s, phase: 'RULING' }, actions: [{ do: 'invoke', purpose: 'yin.rule', ...cur(s) }] };
        case 's.ruling':
          if (s.phase !== 'RULING') break;
          return { state: { ...s, phase: 'EXECUTING' }, actions: [{ do: 'invoke', purpose: executeOf(s.executor!), ...cur(s) }] };
        case 's.task.delivery':
        case 's.tripwire':
        case 'yang.exhausted':
          if (s.phase !== 'EXECUTING') break;
          // a tripwire ends the lane too; reality still gets checked
          return { state: { ...s, phase: 'VERIFYING' }, actions: [{ do: 'verify', ...cur(s) }] };
        case 'gate.verify': {
          if (s.phase !== 'VERIFYING') break;
          const nextLane = LANES[s.lane + 1];
          if (nextLane) {
            return {
              state: { ...s, phase: 'LANE', lane: s.lane + 1 },
              actions: [{ do: 'lane', fromTaskId: LANES[0]!.taskId, taskId: nextLane.taskId, executor: nextLane.executor }],
            };
          }
          return { state: { ...s, phase: 'COMPARING' }, actions: [{ do: 'compare', taskIds: LANES.map((l) => l.taskId) }] };
        }
        case 'gate.compare':
          if (s.phase !== 'COMPARING') break;
          return { state: { ...s, phase: 'ANSWERING' }, actions: [{ do: 'invoke', purpose: 'yin.answer' }] };
        case 'run.answer':
          if (s.phase !== 'ANSWERING') break;
          return { state: { ...s, phase: 'DONE' }, actions: [{ do: 'end', outcome: 'finished' }] };
        default:
          break;
      }
      return { state: s, actions: [] };
    },
  };
}
