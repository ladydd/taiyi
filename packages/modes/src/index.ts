export * from './types';
export * from './dispatch-execute';
export * from './dual-execute';
export * from './claims';
export * from './runner';

import { dispatchExecute } from './dispatch-execute';
import { dualExecute } from './dual-execute';
import type { Budgets, Mode } from './types';

export const MODE_IDS = ['dispatch-execute', 'dual-execute'] as const;
export type ModeId = (typeof MODE_IDS)[number];

export function createMode(id: ModeId, budgets?: Budgets): Mode<unknown> {
  return (id === 'dual-execute' ? dualExecute(budgets) : dispatchExecute(budgets)) as Mode<unknown>;
}
