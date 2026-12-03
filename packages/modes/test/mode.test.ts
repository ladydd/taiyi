import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Criterion, EventDraft, TaiyiEvent, TaskDispatch } from '@taiyi/protocol';
import { emptyBoard, reduceBoard, type Board } from '@taiyi/dojo';
import { DEFAULT_BUDGETS, buildRedispatch, deriveClaims, dispatchExecute, type Action } from '../src/index';

const criteria: Criterion[] = [
  { id: 'c1', description: 'a', check: { kind: 'file_exists', path: 'a.ts' } },
  { id: 'c2', description: 'b', check: { kind: 'unverifiable', reason: 'subjective' } },
];
const dispatch = (taskId: string, attempt: number): TaskDispatch => ({
  taskId,
  attempt,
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

describe('dispatchExecute (P6: always terminates)', () => {
  it('reaches DONE within a bounded number of steps whatever the seats decide', () => {
    const choice = fc.array(fc.nat(), { minLength: 200, maxLength: 200 });
    const budgets = fc.record({
      maxDissentRounds: fc.integer({ min: 0, max: 3 }),
      maxRedispatch: fc.integer({ min: 0, max: 3 }),
      maxTasks: fc.integer({ min: 1, max: 3 }),
      maxToolSteps: fc.constant(5),
      seatTimeoutMs: fc.constant(1000),
    });
    fc.assert(
      fc.property(budgets, choice, (b, picks) => {
        const mode = dispatchExecute(b);
        let { state, actions } = mode.init();
        let i = 0;
        const pick = (n: number) => picks[i++ % picks.length]! % n;
        let steps = 0;
        let taskNo = 0;
        while (actions.length) {
          steps++;
          expect(steps).toBeLessThan(500);
          const a: Action = actions.shift()!;
          const events: EventDraft[] = [];
          if (a.do === 'invoke' && a.purpose === 'yin.plan') events.push({ kind: 's.task.dispatch', actor: 'yin', payload: dispatch(`T${++taskNo}`, 1) });
          else if (a.do === 'invoke' && a.purpose === 'yang.assess') {
            const v = pick(2) === 0 ? { verdict: 'accept' as const } : { verdict: 'clarify' as const, reason: 'q' };
            events.push({ kind: 'gate.assess', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, round: 0, verdict: v } });
            if (v.verdict !== 'accept') events.push({ kind: 's.dissent', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, round: (state as { round: number }).round + 1, kind: 'clarify', reason: 'q' } });
          } else if (a.do === 'invoke' && a.purpose === 'yin.rule') events.push({ kind: 's.ruling', actor: 'yin', payload: { taskId: a.taskId, attempt: a.attempt, round: 1, text: 'r' } });
          else if (a.do === 'invoke' && a.purpose === 'yang.execute') {
            const k = pick(3);
            if (k === 0) events.push({ kind: 's.task.delivery', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, summary: 's', artifacts: [], evidence: [], notes: { observation: null, inference: null, suggestion: null } } });
            else if (k === 1) events.push({ kind: 's.tripwire', actor: 'yang', payload: { taskId: a.taskId, attempt: a.attempt, tripwireId: 'w', observation: 'o' } });
            else events.push({ kind: 'yang.exhausted', actor: 'dojo', payload: { taskId: a.taskId, attempt: a.attempt, reason: 'steps' } });
          } else if (a.do === 'verify') events.push({ kind: 'gate.verify', actor: 'verifier', payload: { taskId: a.taskId, attempt: a.attempt, results: [], passed: pick(2) === 0, durationMs: 0 } });
          else if (a.do === 'invoke' && a.purpose === 'yin.replan') {
            // a seat can only pick from what the mode allows (the seat layer enforces this)
            const action = a.allowed[pick(a.allowed.length)]!;
            const decision =
              action === 'redispatch' ? { action, taskId: a.redispatchable[pick(a.redispatchable.length)]!, lesson: 'l' }
              : action === 'dispatch' ? { action, task: { goal: 'g2', constraints: [], criteria, fixtures: [], advisories: [], tripwires: [] } }
              : action === 'abandon' ? { action, reason: 'r' }
              : { action };
            events.push({ kind: 'yin.decision', actor: 'yin', payload: { decision: decision as never } });
          } else if (a.do === 'dispatch') {
            const d = a.decision;
            events.push({ kind: 's.task.dispatch', actor: 'yin', payload: d.action === 'redispatch' ? { ...dispatch(d.taskId, 1 + (state as { redispatch: Record<string, number> }).redispatch[d.taskId]! + 1) } : dispatch(`T${++taskNo}`, 1) });
          } else if (a.do === 'invoke' && a.purpose === 'yin.answer') events.push({ kind: 'run.answer', actor: 'dojo', payload: { text: 'a', claims: [] } });
          else if (a.do === 'end') events.push({ kind: 'run.finished', actor: 'dojo', payload: {} });

          for (const d of events) {
            const e = stamp(d);
            if (e.kind.startsWith('s.')) expect(mode.allowed(state).has(e.kind as never), `${e.kind} in ${mode.describe(state)}`).toBe(true);
            ({ state, actions: actions } = ((r) => ({ state: r.state, actions: [...actions, ...r.actions] }))(mode.next(state, e)));
          }
        }
        expect(mode.isTerminal(state)).toBe(true);
        expect(mode.describe(state)).toMatch(/^DONE/);
      }),
      { numRuns: 300 },
    );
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
});
