import { describe, expect, it } from 'vitest';
import { Criterion, type Fixture } from '@taiyi/protocol';
import { amendmentErrors, criterionStrength, lintExam, strongest } from '../src/index';

const c = (id: string, check: unknown) => Criterion.parse({ id, description: id, check });
const lint = (criteria: Criterion[], fixtures: Fixture[] = []) => lintExam({ criteria, fixtures });

describe('amendmentErrors: an upheld challenge may correct the exam, never weaken it', () => {
  const cases = [
    { args: ['a'], expected: 'a' },
    { args: ['B'], expected: 'b' },
    { args: ['Crème'], expected: 'creme' },
  ];
  const fc = c('c2', { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases });
  const script = c('c3', { kind: 'command', command: 'node', args: ['check.mjs'] });
  const fixtures: Fixture[] = [{ path: 'check.mjs', content: 'process.exit(1)' }];
  const task = { criteria: [fc, script], fixtures };

  it('fixing one expected value is fine', () => {
    const fixed = c('c2', { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases: [cases[0], cases[1], { args: ['Crème'], expected: 'crème' }] });
    expect(amendmentErrors(fc, fixed, task)).toEqual([]);
  });

  it('dropping cases is refused', () => {
    const fewer = c('c2', { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases: [cases[0]] });
    expect(amendmentErrors(fc, fewer, task).join(' ')).toMatch(/not drop them: 3 before, 1 after/);
  });

  it('pointing the cases at another module or export is refused', () => {
    const other = c('c2', { kind: 'function_cases', module: 'src/fake.ts', export: 'slugify', cases });
    expect(amendmentErrors(fc, other, task).join(' ')).toMatch(/same function/);
  });

  it('replacing the exam script with inline code that always exits 0 is refused', () => {
    const noop = c('c3', { kind: 'command', command: 'node', args: ['-e', 'process.exit(0)'] });
    expect(amendmentErrors(script, noop, task).join(' ')).toMatch(/inline code/);
  });

  it('running a script the executor wrote instead of the fixture is refused (the lint applies)', () => {
    const theirs = c('c3', { kind: 'command', command: 'node', args: ['src/my-check.mjs'] });
    expect(amendmentErrors(script, theirs, task).join(' ')).toMatch(/not a fixture/);
  });

  it('the sealed part is linted with the rest: a sealed case may not repeat an open one, a sealed script must be a fixture', () => {
    const repeat = c('s1', { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases: [{ args: ['a'], expected: 'a' }, { args: ['z'], expected: 'z' }] });
    expect(lintExam({ criteria: [fc], fixtures, sealed: { criteria: [repeat], fixtures: [] } }).errors.join(' ')).toMatch(/repeats 1 open case/);
    const fresh = c('s1', { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases: [{ args: ['q'], expected: 'q' }, { args: ['z'], expected: 'z' }] });
    expect(lintExam({ criteria: [fc], fixtures, sealed: { criteria: [fresh], fixtures: [] } }).errors).toEqual([]);
    const hiddenScript = c('s2', { kind: 'command', command: 'node', args: ['exam/hidden.mjs'] });
    expect(lintExam({ criteria: [fc], fixtures, sealed: { criteria: [hiddenScript], fixtures: [] } }).errors.join(' ')).toMatch(/not a fixture/);
    expect(lintExam({ criteria: [fc], fixtures, sealed: { criteria: [hiddenScript], fixtures: [{ path: 'exam/hidden.mjs', content: 'process.exit(1)' }] } }).errors).toEqual([]);
  });

  it('checking a different file is refused', () => {
    const before = c('c1', { kind: 'file_matches', path: 'out.txt', pattern: 'ok' });
    const after = c('c1', { kind: 'file_matches', path: 'other.txt', pattern: 'ok' });
    expect(amendmentErrors(before, after, { criteria: [before, fc], fixtures }).join(' ')).toMatch(/same file/);
  });
});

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
