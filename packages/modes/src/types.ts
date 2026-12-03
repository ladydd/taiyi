import type { DecisionAction, SLineKind, TaiyiEvent, YinDecision } from '@taiyi/protocol';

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
}

export const DEFAULT_BUDGETS: Budgets = {
  maxDissentRounds: 1,
  maxRedispatch: 2,
  maxTasks: 3,
  maxToolSteps: 20,
  seatTimeoutMs: 120_000,
};

export type Action =
  | { do: 'invoke'; purpose: 'yin.plan' }
  | { do: 'invoke'; purpose: 'yang.assess' | 'yang.execute' | 'yin.rule'; taskId: string; attempt: number }
  | { do: 'invoke'; purpose: 'yin.replan'; allowed: DecisionAction[]; redispatchable: string[] }
  | { do: 'invoke'; purpose: 'yin.answer' }
  | { do: 'verify'; taskId: string; attempt: number }
  | { do: 'dispatch'; decision: Extract<YinDecision, { action: 'redispatch' | 'dispatch' }> }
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
