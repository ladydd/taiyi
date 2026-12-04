import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Criterion, EventDraft, TaiyiEvent, TaskDispatch } from '@taiyi/protocol';
import { emptyBoard, reduceBoard, type Board } from '@taiyi/dojo';
import {
  DEFAULT_BUDGETS,
  applyAmendments,
  buildRedispatch,
  compareLanes,
  deriveClaims,
  dispatchExecute,
  dualExecute,
  type Action,
  type Mode,
} from '../src/index';

const criteria: Criterion[] = [
  { id: 'c1', description: 'a', check: { kind: 'file_exists', path: 'a.ts' } },
  { id: 'c2', description: 'b', check: { kind: 'unverifiable', reason: 'subjective' } },
];
const dispatch = (taskId: string, attempt: number, executor: 'yin' | 'yang' = 'yang'): TaskDispatch => ({
  taskId,
  attempt,
  executor,
  goal: 'g',
  constraints: ['x'],
  criteria,
  fixtures: [{ path: 'exam.mjs', content: 'process.exit(0)' }],
  advisories: [],
  tripwires: [],
  budget: { maxToolSteps: 3, timeoutMs: 1000 },
  lesson: null,
});

let seq = 0;
const stamp = (d: EventDraft): TaiyiEvent => ({ ...d, seq: ++seq, runId: 'r', ts: 't' }) as TaiyiEvent;

/**
 * Drive any mode with arbitrary seat behaviour: every seat answer is drawn from `picks`. The runner's
 * mechanical parts (dispatch ids, lanes, compare) are simulated faithfully.
 */
function simulate(mode: Mode<unknown>, picks: number[]): { state: unknown; steps: number } {
  let { state, actions } = mode.init();
  let i = 0;
  const pick = (n: number) => picks[i++ % picks.length]! % n;
  let steps = 0;
  let taskNo = 0;
  const attempts: Record<string, number> = {};
  const executors: Record<string, 'yin' | 'yang'> = {};
  const newTask = (id: string, executor: 'yin' | 'yang' = 'yang') => {
    attempts[id] = 1;
    executors[id] = executor;
    return dispatch(id, 1, executor);
  };
  while (actions.length) {
    steps++;
    expect(steps).toBeLessThan(800);
    const a: Action = actions.shift()!;
    const events: EventDraft[] = [];
    const taskVerify = (taskId: string, attempt: number, passed: boolean): EventDraft => ({
      kind: 'gate.verify',
      actor: 'verifier',
      payload: { taskId, attempt, passed, durationMs: 0, results: [{ criterionId: 'c1', status: passed ? 'pass' : pick(2) === 0 ? 'fail' : 'error', message: '' }] },
    });
    if (a.do === 'invoke') {
      switch (a.purpose) {
        case 'yin.plan':
          events.push({ kind: 's.task.dispatch', actor: 'yin', payload: newTask(a.taskId ?? `T${++taskNo}`, a.executor) });
          break;
        case 'yang.assess':
        case 'yin.assess': {
          const v = pick(2) === 0 ? { verdict: 'accept' as const } : { verdict: 'clarify' as const, reason: 'q' };
          events.push({ kind: 'gate.assess', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, round: 0, verdict: v } });
          if (v.verdict !== 'accept') events.push({ kind: 's.dissent', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, round: 1 + pick(3), kind: 'clarify', reason: 'q' } });
          break;
        }
        case 'yin.rule':
          events.push({ kind: 's.ruling', actor: 'yin', payload: { taskId: a.taskId, attempt: a.attempt, round: 1, text: 'r' } });
          break;
        case 'yang.execute':
        case 'yin.execute': {
          const k = pick(3);
          if (k === 0) events.push({ kind: 's.task.delivery', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, summary: 's', artifacts: [], evidence: [], notes: { observation: null, inference: null, suggestion: null } } });
          else if (k === 1) events.push({ kind: 's.tripwire', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, tripwireId: 'w', observation: 'o' } });
          else events.push({ kind: 'yang.exhausted', actor: 'dojo', payload: { taskId: a.taskId, attempt: a.attempt, reason: 'steps' } });
          break;
        }
        case 'yang.review': {
          const challenge = pick(2) === 0;
          events.push({ kind: 'gate.review', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, verdict: challenge ? { verdict: 'challenge', criterionId: 'c1', reason: 'r' } : { verdict: 'accept' } } });
          if (challenge) events.push({ kind: 's.challenge', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, criterionId: 'c1', reason: 'r' } });
          break;
        }
        case 'yin.adjudicate': {
          const upheld = pick(2) === 0;
          events.push({
            kind: 's.amend',
            actor: 'yin',
            payload: { taskId: a.taskId, attempt: a.attempt, criterionId: 'c1', upheld, reason: 'r', ...(upheld ? { criterion: criteria[0]! } : {}) },
          });
          break;
        }
        case 'yin.replan': {
          // a seat can only pick from what the mode allows (the seat layer enforces this)
          const action = a.allowed[pick(a.allowed.length)]!;
          const decision =
            action === 'redispatch' ? { action, taskId: a.redispatchable[pick(a.redispatchable.length)]!, lesson: 'l' }
            : action === 'dispatch' ? { action, task: { goal: 'g2', constraints: [], criteria, fixtures: [], advisories: [], tripwires: [] } }
            : action === 'abandon' ? { action, reason: 'r' }
            : { action };
          events.push({ kind: 'yin.decision', actor: 'yin', payload: { decision: decision as never } });
          break;
        }
        case 'yin.answer':
          events.push({ kind: 'run.answer', actor: 'dojo', payload: { text: 'a', claims: [] } });
          break;
      }
    } else if (a.do === 'verify') events.push(taskVerify(a.taskId, a.attempt, pick(2) === 0));
    else if (a.do === 'dispatch') {
      const d = a.decision;
      if (d.action === 'redispatch') {
        attempts[d.taskId] = (attempts[d.taskId] ?? 1) + 1;
        events.push({ kind: 's.task.dispatch', actor: 'yin', payload: dispatch(d.taskId, attempts[d.taskId]!, executors[d.taskId]) });
      } else events.push({ kind: 's.task.dispatch', actor: 'yin', payload: newTask(`T${++taskNo}`) });
    } else if (a.do === 'lane') events.push({ kind: 's.task.dispatch', actor: 'yin', payload: newTask(a.taskId, a.executor) });
    else if (a.do === 'compare') events.push({ kind: 'gate.compare', actor: 'verifier', payload: { lanes: [], winner: null, reason: 'tie' } });
    else if (a.do === 'end') events.push({ kind: 'run.finished', actor: 'dojo', payload: {} });

    for (const d of events) {
      const e = stamp(d);
      if (e.kind.startsWith('s.')) expect(mode.allowed(state).has(e.kind as never), `${e.kind} in ${mode.describe(state)}`).toBe(true);
      const r = mode.next(state, e);
      state = r.state;
      actions = [...actions, ...r.actions];
    }
  }
  return { state, steps };
}

describe('P6: every mode terminates whatever the seats decide', () => {
  const choice = fc.array(fc.nat(), { minLength: 200, maxLength: 200 });
  const budgets = fc.record({
    maxDissentRounds: fc.integer({ min: 0, max: 3 }),
    maxRedispatch: fc.integer({ min: 0, max: 3 }),
    maxTasks: fc.integer({ min: 1, max: 3 }),
    maxToolSteps: fc.constant(5),
    seatTimeoutMs: fc.constant(1000),
    maxChallenges: fc.integer({ min: 0, max: 3 }),
  });

  for (const make of [dispatchExecute, dualExecute]) {
    it(`${make.name}: reaches DONE in bounded steps`, () => {
      fc.assert(
        fc.property(budgets, choice, (b, picks) => {
          const mode = make(b) as Mode<unknown>;
          const { state } = simulate(mode, picks);
          expect(mode.isTerminal(state)).toBe(true);
          expect(mode.describe(state)).toMatch(/^DONE/);
        }),
        { numRuns: 300 },
      );
    });
  }

  it('dual-execute runs both lanes on the same exam, then compares', () => {
    const mode = dualExecute(DEFAULT_BUDGETS);
    const first = mode.init().actions[0]!;
    expect(first).toMatchObject({ do: 'invoke', purpose: 'yin.plan', taskId: 'T1-yang', executor: 'yang' });
  });

  it('only lets the right S-line messages through in each phase', () => {
    const mode = dispatchExecute(DEFAULT_BUDGETS);
    const { state } = mode.init();
    expect([...mode.allowed(state)].sort()).toEqual(['s.abort', 's.task.dispatch']);
    expect(mode.allowed(state).has('s.task.delivery')).toBe(false);
  });
});

describe('buildRedispatch (P5: the exam never changes)', () => {
  it('copies criteria, fixtures, goal, constraints and budget unchanged', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.option(fc.array(fc.string({ minLength: 1 }), { maxLength: 3 }), { nil: undefined }), (lesson, advisories) => {
        const prev = dispatch('T1', 1);
        const next = buildRedispatch(prev, { action: 'redispatch', taskId: 'T1', lesson, ...(advisories ? { advisories } : {}) });
        expect(next.attempt).toBe(2);
        expect(next.lesson).toBe(lesson);
        expect(next.criteria).toEqual(prev.criteria);
        expect(next.fixtures).toEqual(prev.fixtures);
        expect(next.goal).toBe(prev.goal);
        expect(next.constraints).toEqual(prev.constraints);
        expect(next.budget).toEqual(prev.budget);
        next.criteria[0]!.description = 'mutated';
        expect(prev.criteria[0]!.description).toBe('a'); // a deep copy, not a shared reference
      }),
    );
  });
});

describe('deriveClaims (P4: status comes from verification only)', () => {
  function boardWith(statuses: ('pass' | 'fail' | 'error' | 'unverifiable')[]): Board {
    let b = emptyBoard();
    b = reduceBoard(b, stamp({ kind: 's.task.dispatch', actor: 'yin', payload: { ...dispatch('T1', 1), criteria: statuses.map((_, i) => ({ id: `c${i}`, description: 'd', check: { kind: 'file_exists' as const, path: 'a' } })) } }));
    b = reduceBoard(
      b,
      stamp({ kind: 'gate.verify', actor: 'verifier', payload: { taskId: 'T1', attempt: 1, passed: false, durationMs: 0, results: statuses.map((s, i) => ({ criterionId: `c${i}`, status: s, message: '' })) } }),
    );
    return b;
  }

  it('is determined by the cited results and ignores anything yin claims', () => {
    const st = fc.constantFrom('pass' as const, 'fail' as const, 'error' as const, 'unverifiable' as const);
    fc.assert(
      fc.property(fc.array(st, { minLength: 1, maxLength: 6 }), fc.array(fc.nat(), { maxLength: 6 }), fc.constantFrom('verified', 'failed', 'unverified', 'banana'), (statuses, citeIdx, fakeStatus) => {
        const board = boardWith(statuses);
        const ids = [...new Set(citeIdx.map((i) => `c${i % statuses.length}`))];
        const draft = { text: 't', claims: [{ text: 'x', criterionIds: ids, status: fakeStatus } as { text: string; criterionIds: string[] }] };
        const got = deriveClaims(draft, board).claims[0]!.status;
        const cited = ids.map((id) => statuses[Number(id.slice(1))]!);
        const expected = cited.some((s) => s === 'fail' || s === 'error') ? 'failed' : cited.length && cited.every((s) => s === 'pass') ? 'verified' : 'unverified';
        expect(got).toBe(expected);
      }),
      { numRuns: 300 },
    );
  });

  it('unknown criterion ids are unverified, never verified', () => {
    const board = boardWith(['pass']);
    expect(deriveClaims({ text: 't', claims: [{ text: 'x', criterionIds: ['c9'] }] }, board).claims[0]!.status).toBe('unverified');
  });

  it('strength is the strongest passed criterion; amended marks a corrected exam', () => {
    const fc2: Criterion = { id: 'c2', description: 'cases', check: { kind: 'function_cases', module: 'a.ts', export: 'f', cases: [{ args: [], expected: 1 }], timeoutMs: 1000 } };
    let b = emptyBoard();
    b = reduceBoard(b, stamp({ kind: 's.task.dispatch', actor: 'yin', payload: { ...dispatch('T1', 1), criteria: [criteria[0]!, fc2] } }));
    b = reduceBoard(b, stamp({ kind: 's.challenge', actor: 'yang', payload: { taskId: 'T1', attempt: 1, criterionId: 'c2', reason: 'wrong' } }));
    b = reduceBoard(b, stamp({ kind: 's.amend', actor: 'yin', payload: { taskId: 'T1', attempt: 1, criterionId: 'c2', upheld: true, reason: 'ok', criterion: fc2 } }));
    b = reduceBoard(
      b,
      stamp({
        kind: 'gate.verify',
        actor: 'verifier',
        payload: { taskId: 'T1', attempt: 1, passed: true, durationMs: 0, results: [{ criterionId: 'c1', status: 'pass', message: '' }, { criterionId: 'c2', status: 'pass', message: '' }] },
      }),
    );
    const a = deriveClaims({ text: 't', claims: [{ text: 'all', criterionIds: ['c1', 'c2'] }, { text: 'exists', criterionIds: ['c1'] }] }, b);
    expect(a.claims.map((c) => [c.strength, c.amended])).toEqual([
      ['behavioral', true],
      ['existence', false],
    ]);
  });
});

describe('applyAmendments', () => {
  it('replaces only upheld criteria, in order, without touching the input', () => {
    const orig = structuredClone(criteria);
    const fixed = { ...criteria[0]!, description: 'fixed' };
    const out = applyAmendments(criteria, [
      { taskId: 'T1', attempt: 1, criterionId: 'c1', upheld: false, reason: 'no' },
      { taskId: 'T1', attempt: 1, criterionId: 'c1', upheld: true, reason: 'yes', criterion: fixed },
    ]);
    expect(out[0]!.description).toBe('fixed');
    expect(out[1]).toEqual(criteria[1]);
    expect(criteria).toEqual(orig);
  });
});

describe('compareLanes', () => {
  function lane(b: Board, taskId: string, executor: 'yin' | 'yang', statuses: ('pass' | 'fail')[], tools: number): Board {
    b = reduceBoard(b, stamp({ kind: 's.task.dispatch', actor: 'yin', payload: dispatch(taskId, 1, executor) }));
    for (let i = 0; i < tools; i++) b = reduceBoard(b, stamp({ kind: 'yang.tool.result', actor: 'dojo', taskId, payload: { instanceId: 'i', callId: `c${i}`, tool: 't', ok: true, output: '' } }));
    return reduceBoard(
      b,
      stamp({ kind: 'gate.verify', actor: 'verifier', payload: { taskId, attempt: 1, passed: statuses.every((s) => s === 'pass'), durationMs: 0, results: statuses.map((s, i) => ({ criterionId: `c${i}`, status: s, message: '' })) } }),
    );
  }
  it('more passed criteria wins; then fewer tool calls; else a tie', () => {
    const b1 = lane(lane(emptyBoard(), 'A', 'yang', ['pass', 'fail'], 2), 'B', 'yin', ['pass', 'pass'], 9);
    expect(compareLanes(b1, ['A', 'B']).winner).toBe('B');
    const b2 = lane(lane(emptyBoard(), 'A', 'yang', ['pass'], 2), 'B', 'yin', ['pass'], 5);
    expect(compareLanes(b2, ['A', 'B']).winner).toBe('A');
    const b3 = lane(lane(emptyBoard(), 'A', 'yang', ['pass'], 3), 'B', 'yin', ['pass'], 3);
    expect(compareLanes(b3, ['A', 'B'])).toMatchObject({ winner: null, reason: expect.stringMatching(/tie/) });
  });
});
