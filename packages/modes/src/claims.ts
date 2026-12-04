import type {
  Answer,
  AnswerDraft,
  ClaimStatus,
  Comparison,
  Criterion,
  ExamAmendment,
  Seat,
  Strength,
  TaskBody,
  TaskBudget,
  TaskDispatch,
  YinDecision,
} from '@taiyi/protocol';
import type { Board, BoardAttempt, BoardTask } from '@taiyi/dojo';
import { criterionStrength, strongest } from '@taiyi/gates';

/*
 * Mechanical rules the dojo applies. Yin never gets to set a claim status or strength, and the exam
 * only changes through an upheld challenge, never through a retry.
 */

/** The effective exam: the dispatched criteria with every upheld amendment applied, in order. */
export function applyAmendments(criteria: readonly Criterion[], amendments: readonly ExamAmendment[]): Criterion[] {
  let out = structuredClone([...criteria]);
  for (const a of amendments) {
    if (a.upheld && a.criterion) out = out.map((c) => (c.id === a.criterionId ? structuredClone(a.criterion!) : c));
  }
  return out;
}

function resolve(board: Board, ref: string): { task: BoardTask; attempt: BoardAttempt; criterionId: string } | undefined {
  const [taskPart, idPart] = ref.includes(':') ? (ref.split(':', 2) as [string, string]) : [undefined, ref];
  const winner = board.comparison?.winner ?? undefined;
  const candidates = [...board.tasks]
    .reverse()
    .filter((t) => (taskPart ? t.taskId === taskPart : true) && [...t.criteria, ...(t.sealed ?? [])].some((c) => c.id === idPart));
  // unqualified ids prefer the winning lane in a comparison, else the latest task that has them
  const task = (!taskPart && winner ? candidates.find((t) => t.taskId === winner) : undefined) ?? candidates[0];
  if (!task) return undefined;
  const attempt = [...task.attempts].reverse().find((a) => a.verify);
  return attempt ? { task, attempt, criterionId: idPart } : undefined;
}

/**
 * Claim status and strength are functions of verification results only:
 *  - every cited criterion passed           -> verified
 *  - any cited criterion failed or errored  -> failed
 *  - nothing cited / unknown / unverifiable -> unverified
 * strength = the strongest *passed* cited criterion. amended = a cited criterion was corrected.
 */
export function deriveClaims(draft: AnswerDraft, board: Board): Answer {
  return {
    text: draft.text,
    claims: draft.claims.map((c) => {
      const statuses: string[] = [];
      const strengths: Strength[] = [];
      const evidence = new Set<number>();
      let amended = false;
      for (const ref of c.criterionIds) {
        const hit = resolve(board, ref);
        const r = hit?.attempt.verify?.results.find((x) => x.criterionId === hit.criterionId);
        statuses.push(r ? r.status : 'unknown');
        if (!hit || !r) continue;
        if (hit.task.amended.includes(hit.criterionId)) amended = true;
        const crit = [...hit.task.criteria, ...(hit.task.sealed ?? [])].find((x) => x.id === hit.criterionId);
        if (r.status === 'pass' && crit) strengths.push(criterionStrength(crit.check));
        // Only criteria that were actually checked carry evidence; an unverified claim gets none.
        if (r.status !== 'unverifiable') {
          if (hit.attempt.verifySeq) evidence.add(hit.attempt.verifySeq);
          for (const s of hit.attempt.citedEvidence ?? []) evidence.add(s);
        }
      }
      let status: ClaimStatus;
      if (statuses.some((s) => s === 'fail' || s === 'error')) status = 'failed';
      else if (statuses.length > 0 && statuses.every((s) => s === 'pass')) status = 'verified';
      else status = 'unverified';
      return {
        text: c.text,
        criterionIds: c.criterionIds,
        status,
        strength: status === 'verified' ? strongest(strengths) : 'none',
        amended,
        evidence: [...evidence].sort((a, b) => a - b),
      };
    }),
  };
}

/** dual-execute: compare lanes by their latest verification. Deterministic. */
export function compareLanes(board: Board, taskIds: readonly string[]): Comparison {
  const lanes = taskIds.map((id) => {
    const t = board.tasks.find((x) => x.taskId === id);
    const a = t ? [...t.attempts].reverse().find((x) => x.verify) : undefined;
    const results = a?.verify?.results ?? [];
    return {
      taskId: id,
      executor: (t?.executor ?? 'yang') as Seat,
      passed: results.filter((r) => r.status === 'pass').length,
      total: results.filter((r) => r.status !== 'unverifiable').length,
      toolCalls: a?.evidence.length ?? 0,
    };
  });
  const sorted = [...lanes].sort((x, y) => y.passed - x.passed || x.toolCalls - y.toolCalls);
  const [first, second] = sorted;
  if (!first) return { lanes, winner: null, reason: 'no lanes' };
  if (!second) return { lanes, winner: first.taskId, reason: 'only one lane' };
  if (first.passed !== second.passed) {
    return { lanes, winner: first.taskId, reason: `${first.taskId} passed ${first.passed}/${first.total}, ${second.taskId} passed ${second.passed}/${second.total}` };
  }
  if (first.toolCalls !== second.toolCalls) {
    return { lanes, winner: first.taskId, reason: `both passed ${first.passed}; ${first.taskId} needed fewer tool calls (${first.toolCalls} vs ${second.toolCalls})` };
  }
  return { lanes, winner: null, reason: `tie: both passed ${first.passed} with ${first.toolCalls} tool calls` };
}

export function newDispatch(taskId: string, body: TaskBody, budget: TaskBudget, executor: Seat = 'yang'): TaskDispatch {
  return {
    taskId,
    attempt: 1,
    executor,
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
 * A retry is built mechanically from the previous dispatch. Goal, constraints, fixtures and budget are
 * copied unchanged; the criteria are the effective exam (dispatched + upheld amendments). Yin can only
 * change the lesson, advisories and tripwires.
 */
export function buildRedispatch(
  prev: TaskDispatch,
  d: Extract<YinDecision, { action: 'redispatch' }>,
  effectiveCriteria: readonly Criterion[] = prev.criteria,
): TaskDispatch {
  return {
    ...structuredClone(prev),
    criteria: structuredClone([...effectiveCriteria]),
    attempt: prev.attempt + 1,
    lesson: d.lesson,
    advisories: d.advisories ?? prev.advisories,
    tripwires: d.tripwires ?? prev.tripwires,
  };
}

/** dual-execute: the same exam for another seat. */
export function buildLane(prev: TaskDispatch, taskId: string, executor: Seat): TaskDispatch {
  return { ...structuredClone(prev), taskId, executor, attempt: 1, lesson: null };
}
