import { describe, expect, it } from 'vitest';
import {
  EVENT_KINDS,
  ProtocolError,
  SLINE_KINDS,
  TaskBody,
  TaskDelivery,
  isSafeRelativePath,
  isSLine,
  parseEvent,
  parsePayload,
} from '../src/index';

const body = {
  goal: 'implement slugify',
  criteria: [
    { id: 'c1', description: 'file exists', check: { kind: 'file_exists', path: 'src/slugify.ts' } },
    {
      id: 'c2',
      description: 'cases pass',
      check: {
        kind: 'function_cases',
        module: 'src/slugify.ts',
        export: 'slugify',
        cases: [{ args: ['Hello World!'], expected: 'hello-world' }],
      },
    },
  ],
};

describe('S-line catalog', () => {
  it('has exactly the eight S-line kinds, all prefixed with "s."', () => {
    expect([...SLINE_KINDS].sort()).toEqual(
      ['s.abort', 's.amend', 's.challenge', 's.dissent', 's.ruling', 's.task.delivery', 's.task.dispatch', 's.tripwire'].sort(),
    );
    for (const k of EVENT_KINDS) expect(isSLine(k)).toBe(k.startsWith('s.'));
  });
});

describe('TaskBody', () => {
  it('rejects duplicate sealed fixture paths, like duplicate open ones', () => {
    const f = { path: 'exam/check.mjs', content: '' };
    const r = TaskBody.safeParse({ ...body, sealed: { criteria: [], fixtures: [f, f] } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('duplicate sealed fixture path');
    expect(TaskBody.safeParse({ ...body, sealed: { criteria: [], fixtures: [f] } }).success).toBe(true);
  });

  it('accepts a valid body and applies defaults', () => {
    const t = TaskBody.parse(body);
    expect(t.constraints).toEqual([]);
    expect(t.fixtures).toEqual([]);
    const c2 = t.criteria[1]!.check;
    expect(c2.kind === 'function_cases' && c2.timeoutMs).toBe(30_000);
  });

  it('rejects duplicate criterion ids with a field path', () => {
    const bad = { ...body, criteria: [body.criteria[0], body.criteria[0]] };
    const r = TaskBody.safeParse(bad);
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]!.path).toEqual(['criteria', 1, 'id']);
  });

  it('rejects checks outside the menu', () => {
    const bad = { ...body, criteria: [{ id: 'c1', description: 'x', check: { kind: 'llm_judge' } }] };
    expect(TaskBody.safeParse(bad).success).toBe(false);
  });

  it('accepts an explicitly unverifiable criterion', () => {
    const ok = { ...body, criteria: [{ id: 'c1', description: 'tone', check: { kind: 'unverifiable', reason: 'subjective' } }] };
    expect(TaskBody.safeParse(ok).success).toBe(true);
  });

  it('rejects escaping fixture paths', () => {
    for (const path of ['../x', 'a/../../b', '/etc/passwd', 'C:\\x', '\\\\server\\share']) {
      const bad = { ...body, fixtures: [{ path, content: '' }] };
      expect(TaskBody.safeParse(bad).success, path).toBe(false);
    }
  });
});

describe('isSafeRelativePath', () => {
  it('accepts plain relative paths', () => {
    for (const p of ['a.ts', 'src/a.ts', 'src\\a.ts', './a', 'a..b/c']) expect(isSafeRelativePath(p), p).toBe(true);
  });
  it('rejects absolute, parent and NUL paths', () => {
    for (const p of ['', '..', 'a/..', '/a', '\\a', 'D:a', 'a\0b']) expect(isSafeRelativePath(p), p).toBe(false);
  });
});

describe('TaskDelivery notes', () => {
  const base = { taskId: 'T1', attempt: 1, summary: 'done', artifacts: [], evidence: [] };
  it('accepts all-null notes ("nothing to report" is a valid note)', () => {
    expect(TaskDelivery.safeParse({ ...base, notes: { observation: null, inference: null, suggestion: null } }).success).toBe(true);
  });
  it('requires every note field to be present', () => {
    expect(TaskDelivery.safeParse({ ...base, notes: { observation: null } }).success).toBe(false);
  });
});

describe('ExamAmendment', () => {
  const base = { taskId: 'T1', attempt: 1, criterionId: 'c2', reason: 'r' };
  const crit = { id: 'c2', description: 'd', check: { kind: 'file_exists', path: 'a' } };
  it('a rejected challenge needs no criterion', () => {
    expect(parsePayload('s.amend', { ...base, upheld: false }).upheld).toBe(false);
  });
  it('an upheld challenge must carry the corrected criterion with the same id', () => {
    expect(() => parsePayload('s.amend', { ...base, upheld: true })).toThrow(ProtocolError);
    expect(() => parsePayload('s.amend', { ...base, upheld: true, criterion: { ...crit, id: 'c9' } })).toThrow(ProtocolError);
    expect(parsePayload('s.amend', { ...base, upheld: true, criterion: crit }).criterion!.id).toBe('c2');
  });
});

describe('parsePayload / parseEvent', () => {
  it('throws a ProtocolError with field paths', () => {
    try {
      parsePayload('s.ruling', { taskId: 'T1', attempt: 1, round: 0, text: '' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ProtocolError);
      const paths = (e as ProtocolError).issues.map((i) => i.path);
      expect(paths).toContain('round');
      expect(paths).toContain('text');
    }
  });

  it('round-trips a full event and rejects unknown kinds', () => {
    const ev = { seq: 1, runId: 'r1', ts: '2026-01-01T00:00:00.000Z', kind: 'run.finished', actor: 'dojo', payload: {} };
    expect(parseEvent(JSON.parse(JSON.stringify(ev)))).toEqual(ev);
    expect(() => parseEvent({ ...ev, kind: 'nope' })).toThrow(ProtocolError);
  });
});
