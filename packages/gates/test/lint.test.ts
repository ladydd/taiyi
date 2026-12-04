import { describe, expect, it } from 'vitest';
import { Criterion, type Fixture } from '@taiyi/protocol';
import { criterionStrength, lintExam, strongest } from '../src/index';

const c = (id: string, check: unknown) => Criterion.parse({ id, description: id, check });
const lint = (criteria: Criterion[], fixtures: Fixture[] = []) => lintExam({ criteria, fixtures });

describe('lintExam', () => {
  it('rejects an exam with nothing verifiable', () => {
    expect(lint([c('c1', { kind: 'unverifiable', reason: 'taste' })]).errors[0]).toMatch(/no verifiable criterion/);
  });

  it('rejects existence-only checks on code', () => {
    const r = lint([c('c1', { kind: 'file_exists', path: 'src/a.ts' })]);
    expect(r.errors[0]).toMatch(/produces code \(src\/a\.ts\).*function_cases or command/);
  });

  it('accepts existence-only checks on non-code artifacts', () => {
    expect(lint([c('c1', { kind: 'file_exists', path: 'out/report.md' })]).errors).toEqual([]);
  });

  it('accepts code with a behavioural check', () => {
    const r = lint([
      c('c1', { kind: 'file_exists', path: 'src/a.ts' }),
      c('c2', { kind: 'function_cases', module: 'src/a.ts', export: 'f', cases: [{ args: [1], expected: 1 }, { args: [2], expected: 2 }] }),
    ]);
    expect(r).toEqual({ errors: [], warnings: [] });
  });

  it('rejects a command that runs a script yang could write', () => {
    const r = lint([c('c1', { kind: 'command', command: 'node', args: ['test.mjs'] })]);
    expect(r.errors[0]).toMatch(/runs "test\.mjs", which is not a fixture/);
  });

  it('accepts a command whose script is a fixture, or an inline -e script', () => {
    expect(lint([c('c1', { kind: 'command', command: 'node', args: ['./tests/exam.mjs'] })], [{ path: 'tests/exam.mjs', content: '' }]).errors).toEqual([]);
    expect(lint([c('c1', { kind: 'command', command: 'node', args: ['-e', "import('./a.js')"] })]).errors).toEqual([]);
  });

  it('warns about a single function case', () => {
    const r = lint([c('c1', { kind: 'function_cases', module: 'a.js', export: 'f', cases: [{ args: [], expected: 1 }] })]);
    expect(r.errors).toEqual([]);
    expect(r.warnings[0]).toMatch(/only 1 case/);
  });
});

describe('strength', () => {
  it('ranks behavioural > structural > existence > none', () => {
    expect(criterionStrength({ kind: 'command', command: 'node', args: [], expectExitCode: 0, timeoutMs: 1 })).toBe('behavioral');
    expect(criterionStrength({ kind: 'json_schema', path: 'a', schema: {} })).toBe('structural');
    expect(criterionStrength({ kind: 'file_exists', path: 'a' })).toBe('existence');
    expect(criterionStrength({ kind: 'unverifiable', reason: 'x' })).toBe('none');
    expect(strongest(['existence', 'behavioral', 'structural'])).toBe('behavioral');
    expect(strongest([])).toBe('none');
  });
});
