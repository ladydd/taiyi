import type { DecisionAction, SLineKind, Seat, TaiyiEvent, YinDecision } from '@taiyi/protocol';

/*
 * A mode is one way of combining yin and yang. It is a pure state machine: given its state and the
 * event the dojo just appended, it returns the next state and what should happen next. It does no
 * I/O and calls no model. The runner executes the actions.
 */

export interface Budgets {
  /** dissent/clarify rounds per attempt */
  maxDissentRounds: number;
  /** redispatches per task */
  maxRedispatch: number;
  /** distinct tasks per run */
  maxTasks: number;
  /** tool steps per execution */
  maxToolSteps: number;
  /** timeout per seat invocation */
  seatTimeoutMs: number;
  /** exam challenges per task (0 disables the review step) */
  maxChallenges: number;
}

export const DEFAULT_BUDGETS: Budgets = {
  maxDissentRounds: 1,
  maxRedispatch: 2,
  maxTasks: 3,
  maxToolSteps: 20,
  seatTimeoutMs: 120_000,
  maxChallenges: 1,
};

export type TaskPurpose = 'yang.assess' | 'yin.assess' | 'yang.execute' | 'yin.execute' | 'yin.rule' | 'yang.review' | 'yin.adjudicate';

export type Action =
  /** taskId/executor let a mode choose the id and the executing seat of the first task */
  | { do: 'invoke'; purpose: 'yin.plan'; taskId?: string; executor?: Seat }
  | { do: 'invoke'; purpose: TaskPurpose; taskId: string; attempt: number }
  | { do: 'invoke'; purpose: 'yin.replan'; allowed: DecisionAction[]; redispatchable: string[] }
  | { do: 'invoke'; purpose: 'yin.answer' }
  | { do: 'verify'; taskId: string; attempt: number }
  | { do: 'dispatch'; decision: Extract<YinDecision, { action: 'redispatch' | 'dispatch' }> }
  /** dual-execute: hand the same exam to another seat as a new task */
  | { do: 'lane'; fromTaskId: string; taskId: string; executor: Seat }
  /** dual-execute: compare lanes by verification results */
  | { do: 'compare'; taskIds: string[] }
  | { do: 'end'; outcome: 'finished' | 'failed'; reason?: string };

export interface Mode<S> {
  readonly id: string;
  readonly budgets: Budgets;
  init(): { state: S; actions: Action[] };
  next(state: S, event: TaiyiEvent): { state: S; actions: Action[] };
  /** S-line message kinds allowed in this state (s.abort is always allowed while running). */
  allowed(state: S): ReadonlySet<SLineKind>;
  /** A short label for logs and violations. */
  describe(state: S): string;
  isTerminal(state: S): boolean;
}

export const assessOf = (s: Seat): TaskPurpose => (s === 'yang' ? 'yang.assess' : 'yin.assess');
export const executeOf = (s: Seat): TaskPurpose => (s === 'yang' ? 'yang.execute' : 'yin.execute');
