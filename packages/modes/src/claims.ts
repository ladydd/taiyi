import type { Answer, AnswerDraft, ClaimStatus, TaskBody, TaskDispatch, TaskBudget, YinDecision } from '@taiyi/protocol';
import type { Board, BoardAttempt } from '@taiyi/dojo';

/*
 * Mechanical rules the dojo applies. Yin never gets to set a claim status, and never gets to touch
 * the exam when a task is retried.
 */

/** Find the attempt that last produced a verification report for the criterion. */
function lastVerified(board: Board, ref: string): { attempt: BoardAttempt; criterionId: string } | undefined {
  const [taskPart, idPart] = ref.includes(':') ? (ref.split(':', 2) as [string, string]) : [undefined, ref];
  const tasks = [...board.tasks].reverse().filter((t) => (taskPart ? t.taskId === taskPart : true) && t.criteria.some((c) => c.id === idPart));
  const task = tasks[0];
  if (!task) return undefined;
  const attempt = [...task.attempts].reverse().find((a) => a.verify);
  return attempt ? { attempt, criterionId: idPart } : undefined;
}

/**
 * Claim status is a function of verification results only:
 *  - every cited criterion passed           -> verified
 *  - any cited criterion failed or errored  -> failed
 *  - nothing cited / unknown / unverifiable -> unverified
 * Criterion ids may be qualified as "T2:c1"; unqualified ids resolve to the latest task that has them.
 */
export function deriveClaims(draft: AnswerDraft, board: Board): Answer {
  return {
    text: draft.text,
    claims: draft.claims.map((c) => {
      const statuses: ('pass' | 'fail' | 'error' | 'unverifiable' | 'unknown')[] = [];
      const evidence = new Set<number>();
      for (const ref of c.criterionIds) {
        const hit = lastVerified(board, ref);
        const r = hit?.attempt.verify?.results.find((x) => x.criterionId === hit.criterionId);
        statuses.push(r ? r.status : 'unknown');
        // Only criteria that were actually checked carry evidence; an unverified claim gets none.
        if (hit && r && r.status !== 'unverifiable') {
          if (hit.attempt.verifySeq) evidence.add(hit.attempt.verifySeq);
          for (const s of hit.attempt.citedEvidence ?? []) evidence.add(s);
        }
      }
      let status: ClaimStatus;
      if (statuses.some((s) => s === 'fail' || s === 'error')) status = 'failed';
      else if (statuses.length > 0 && statuses.every((s) => s === 'pass')) status = 'verified';
      else status = 'unverified';
      return { text: c.text, criterionIds: c.criterionIds, status, evidence: [...evidence].sort((a, b) => a - b) };
    }),
  };
}

export function newDispatch(taskId: string, body: TaskBody, budget: TaskBudget): TaskDispatch {
  return {
    taskId,
    attempt: 1,
    goal: body.goal,
    constraints: body.constraints,
    criteria: body.criteria,
    fixtures: body.fixtures,
    advisories: body.advisories,
    tripwires: body.tripwires,
    budget,
    lesson: null,
  };
}

/**
 * A retry is built mechanically from the previous dispatch. Goal, constraints, criteria, fixtures and
 * budget are copied unchanged; yin can only change the lesson, advisories and tripwires.
 */
export function buildRedispatch(prev: TaskDispatch, d: Extract<YinDecision, { action: 'redispatch' }>): TaskDispatch {
  return {
    ...structuredClone(prev),
    attempt: prev.attempt + 1,
    lesson: d.lesson,
    advisories: d.advisories ?? prev.advisories,
    tripwires: d.tripwires ?? prev.tripwires,
  };
}
