import type { DecisionAction, SLineKind, TaiyiEvent } from '@taiyi/protocol';
import { DEFAULT_BUDGETS, type Action, type Budgets, type Mode } from './types';

/*
 * Mode 1: yin dispatches, yang executes, yin's hand verifies, yin replans.
 *
 *   PLANNING ─dispatch→ ASSESSING ─accept→ EXECUTING ─delivery|exhausted→ VERIFYING ─verify→ REPLANNING
 *                         │  ▲                  │                                              │
 *                 dissent ▼  │ ruling (rounds)  └──────────── tripwire ───────────────────────▶│
 *                        RULING ─ruling (no rounds left)→ EXECUTING                           │
 *   REPLANNING ─redispatch|dispatch→ ASSESSING      REPLANNING ─finish|abandon→ ANSWERING ─answer→ DONE
 */

export type Phase =
  | 'PLANNING'
  | 'ASSESSING'
  | 'RULING'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'REPLANNING'
  | 'ANSWERING'
  | 'DONE'
  | 'FAILED'
  | 'ABORTED';

export interface DEState {
  phase: Phase;
  taskId?: string;
  attempt?: number;
  /** dissent rounds used in the current attempt */
  round: number;
  tasks: string[];
  redispatch: Record<string, number>;
}

const ALLOWED: Record<Phase, readonly SLineKind[]> = {
  PLANNING: ['s.task.dispatch'],
  ASSESSING: ['s.dissent'],
  RULING: ['s.ruling'],
  EXECUTING: ['s.task.delivery', 's.tripwire'],
  VERIFYING: [],
  REPLANNING: ['s.task.dispatch'],
  ANSWERING: [],
  DONE: [],
  FAILED: [],
  ABORTED: [],
};

const TERMINAL: ReadonlySet<Phase> = new Set(['DONE', 'FAILED', 'ABORTED']);

export function dispatchExecute(budgets: Budgets = DEFAULT_BUDGETS): Mode<DEState> {
  const replan = (s: DEState): Action => {
    const redispatchable = s.tasks.filter((t) => (s.redispatch[t] ?? 0) < budgets.maxRedispatch);
    const allowed: DecisionAction[] = ['finish'];
    if (redispatchable.length) allowed.push('redispatch');
    if (s.tasks.length < budgets.maxTasks) allowed.push('dispatch');
    allowed.push('abandon');
    return { do: 'invoke', purpose: 'yin.replan', allowed, redispatchable };
  };
  const current = (s: DEState) => ({ taskId: s.taskId!, attempt: s.attempt! });

  return {
    id: 'dispatch-execute',
    budgets,
    init: () => ({ state: { phase: 'PLANNING', round: 0, tasks: [], redispatch: {} }, actions: [{ do: 'invoke', purpose: 'yin.plan' }] }),
    allowed: (s) => new Set<SLineKind>(TERMINAL.has(s.phase) ? [] : [...ALLOWED[s.phase], 's.abort']),
    describe: (s) => (s.taskId ? `${s.phase} ${s.taskId}#${s.attempt}` : s.phase),
    isTerminal: (s) => TERMINAL.has(s.phase),

    next(s, e: TaiyiEvent) {
      if (TERMINAL.has(s.phase)) return { state: s, actions: [] };
      switch (e.kind) {
        case 's.abort':
          return { state: { ...s, phase: 'ABORTED' }, actions: [] };
        case 'run.failed':
          return { state: { ...s, phase: 'FAILED' }, actions: [] };
        case 'run.aborted':
          return { state: { ...s, phase: 'ABORTED' }, actions: [] };
        case 'run.finished':
          return { state: { ...s, phase: 'DONE' }, actions: [] };

        case 's.task.dispatch': {
          if (s.phase !== 'PLANNING' && s.phase !== 'REPLANNING') break;
          const { taskId, attempt } = e.payload;
          const tasks = s.tasks.includes(taskId) ? s.tasks : [...s.tasks, taskId];
          const n: DEState = { ...s, phase: 'ASSESSING', taskId, attempt, round: 0, tasks, redispatch: { ...s.redispatch, [taskId]: attempt - 1 } };
          return { state: n, actions: [{ do: 'invoke', purpose: 'yang.assess', ...current(n) }] };
        }
        case 'gate.assess':
          if (s.phase !== 'ASSESSING') break;
          if (e.payload.verdict.verdict === 'accept') {
            return { state: { ...s, phase: 'EXECUTING' }, actions: [{ do: 'invoke', purpose: 'yang.execute', ...current(s) }] };
          }
          return { state: s, actions: [] }; // the runner follows up with s.dissent
        case 's.dissent':
          if (s.phase !== 'ASSESSING') break;
          return { state: { ...s, phase: 'RULING', round: e.payload.round }, actions: [{ do: 'invoke', purpose: 'yin.rule', ...current(s) }] };
        case 's.ruling':
          if (s.phase !== 'RULING') break;
          if (s.round < budgets.maxDissentRounds) {
            return { state: { ...s, phase: 'ASSESSING' }, actions: [{ do: 'invoke', purpose: 'yang.assess', ...current(s) }] };
          }
          return { state: { ...s, phase: 'EXECUTING' }, actions: [{ do: 'invoke', purpose: 'yang.execute', ...current(s) }] };
        case 's.task.delivery':
        case 'yang.exhausted':
          if (s.phase !== 'EXECUTING') break;
          return { state: { ...s, phase: 'VERIFYING' }, actions: [{ do: 'verify', ...current(s) }] };
        case 's.tripwire': {
          if (s.phase !== 'EXECUTING') break;
          const n: DEState = { ...s, phase: 'REPLANNING' };
          return { state: n, actions: [replan(n)] };
        }
        case 'gate.verify': {
          if (s.phase !== 'VERIFYING') break;
          const n: DEState = { ...s, phase: 'REPLANNING' };
          return { state: n, actions: [replan(n)] };
        }
        case 'yin.decision': {
          if (s.phase !== 'REPLANNING') break;
          const d = e.payload.decision;
          if (d.action === 'finish' || d.action === 'abandon') {
            return { state: { ...s, phase: 'ANSWERING' }, actions: [{ do: 'invoke', purpose: 'yin.answer' }] };
          }
          return { state: s, actions: [{ do: 'dispatch', decision: d }] };
        }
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
