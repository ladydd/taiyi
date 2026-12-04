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

  it('dropping the exam script for node -v or no arguments is refused', () => {
    for (const args of [['-v'], [], ['--version']]) {
      const errs = amendmentErrors(script, c('c3', { kind: 'command', command: 'node', args }), task).join(' ');
      expect(errs, args.join(' ')).toMatch(/must still run the exam script check\.mjs/);
    }
    // fixing other arguments while keeping the script is fine
    expect(amendmentErrors(script, c('c3', { kind: 'command', command: 'node', args: ['check.mjs', 'out.json'] }), task)).toEqual([]);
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

  it('refuses node with no script and no inline code: node -v, node --version, bare node', () => {
    for (const args of [['-v'], ['--version'], []]) {
      expect(lint([c('c1', { kind: 'command', command: 'node', args })]).errors.join(' '), args.join(' ')).toMatch(/without a script or inline code/);
    }
  });

  it('keeps open and sealed fixtures apart', () => {
    const open = c('c1', { kind: 'function_cases', module: 'a.js', export: 'f', cases: [{ args: [1], expected: 1 }, { args: [2], expected: 2 }] });
    const sealedRunsOpen = c('s1', { kind: 'command', command: 'node', args: ['exam/check.mjs'] });
    const r1 = lintExam({ criteria: [open], fixtures: [{ path: 'exam/check.mjs', content: '' }], sealed: { criteria: [sealedRunsOpen], fixtures: [] } });
    expect(r1.errors.join(' ')).toMatch(/sealed criterion s1 runs "exam\/check\.mjs", an open fixture/);
    const openRunsSealed = c('c2', { kind: 'command', command: 'node', args: ['exam/hidden.mjs'] });
    const r2 = lintExam({ criteria: [open, openRunsSealed], fixtures: [], sealed: { criteria: [], fixtures: [{ path: 'exam/hidden.mjs', content: '' }] } });
    expect(r2.errors.join(' ')).toMatch(/open criterion c2 runs "exam\/hidden\.mjs", a sealed fixture/);
    const ok = lintExam({ criteria: [open], fixtures: [], sealed: { criteria: [sealedRunsOpen], fixtures: [{ path: 'exam/check.mjs', content: '' }] } });
    expect(ok.errors).toEqual([]);
  });

  it('counts open and sealed cases of the same function together (demo --sealed: 1 open + 4 sealed)', () => {
    const fn = (id: string, n: number) =>
      c(id, { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases: Array.from({ length: n }, (_, i) => ({ args: [`${id}-${i}`], expected: i })) });
    expect(lintExam({ criteria: [fn('c1', 1)], fixtures: [], sealed: { criteria: [fn('s1', 4)], fixtures: [] } }).warnings).toEqual([]);
    expect(lintExam({ criteria: [fn('c1', 1)], fixtures: [] }).warnings.join(' ')).toMatch(/only 1 case/);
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
