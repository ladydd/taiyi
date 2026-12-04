import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Criterion, type Fixture } from '@taiyi/protocol';
import { nodeFeatureFlags, verify } from '../src/index';

const dirs: string[] = [];
function setup(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'taiyi-gates-'));
  dirs.push(root);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(workspace, p, '..'), { recursive: true });
    writeFileSync(join(workspace, p), c);
  }
  return { root, workspace, verifyDir: join(root, 'verify', 'T1-1'), tmpDir: join(root, 'tmp') };
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const crit = (id: string, check: unknown) => Criterion.parse({ id, description: id, check });

async function run(files: Record<string, string>, criteria: Criterion[], fixtures: Fixture[] = [], allow = ['node']) {
  const s = setup(files);
  return verify({ taskId: 'T1', attempt: 1, ...s, criteria, fixtures, commandAllowlist: allow });
}

const SLUGIFY_OK = `export function slugify(t: string): string {
  return t.trim().toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}`;
const SLUGIFY_BUGGY = `export function slugify(t: string): string {
  return t.trim().toLowerCase().replace(/[^\\p{L}\\p{N}]/gu, '-').replace(/^-+|-+$/g, '');
}`;
const cases = [
  { args: ['Hello World!'], expected: 'hello-world' },
  { args: ['  多余  空格 '], expected: '多余-空格' },
  { args: ['A -- B'], expected: 'a-b' },
];

describe('node feature flags', () => {
  it('adds type stripping and the older permission flag only where this Node needs them', () => {
    expect(nodeFeatureFlags('22.12.0')).toEqual({ stripTypes: ['--experimental-strip-types'], permission: '--experimental-permission' });
    expect(nodeFeatureFlags('22.16.0')).toEqual({ stripTypes: ['--experimental-strip-types'], permission: '--permission' });
    expect(nodeFeatureFlags('22.18.0')).toEqual({ stripTypes: [], permission: '--permission' });
    expect(nodeFeatureFlags('23.5.0')).toEqual({ stripTypes: ['--experimental-strip-types'], permission: '--permission' });
    expect(nodeFeatureFlags('24.0.0')).toEqual({ stripTypes: [], permission: '--permission' });
    expect(nodeFeatureFlags('26.14.0')).toEqual({ stripTypes: [], permission: '--permission' });
  });
});

describe('verify: file checks', () => {
  it('file_exists passes and fails on reality', async () => {
    const r = await run({ 'a.txt': 'x' }, [crit('c1', { kind: 'file_exists', path: 'a.txt' }), crit('c2', { kind: 'file_exists', path: 'b.txt' })]);
    expect(r.results.map((x) => x.status)).toEqual(['pass', 'fail']);
    expect(r.passed).toBe(false);
  });

  it('file_matches uses the regex; an invalid regex is an error, not a crash', async () => {
    const r = await run({ 'a.txt': 'hello world' }, [
      crit('c1', { kind: 'file_matches', path: 'a.txt', pattern: '^hello' }),
      crit('c2', { kind: 'file_matches', path: 'a.txt', pattern: 'HELLO', flags: 'i' }),
      crit('c3', { kind: 'file_matches', path: 'a.txt', pattern: '(' }),
    ]);
    expect(r.results.map((x) => x.status)).toEqual(['pass', 'pass', 'error']);
  });

  it('json_schema validates file content', async () => {
    const schema = { type: 'object', required: ['n'], properties: { n: { type: 'number' } } };
    const r = await run({ 'good.json': '{"n":1}', 'bad.json': '{"n":"x"}', 'broken.json': '{' }, [
      crit('c1', { kind: 'json_schema', path: 'good.json', schema }),
      crit('c2', { kind: 'json_schema', path: 'bad.json', schema }),
      crit('c3', { kind: 'json_schema', path: 'broken.json', schema }),
    ]);
    expect(r.results.map((x) => x.status)).toEqual(['pass', 'fail', 'fail']);
  });
});

describe('verify: command', () => {
  it('compares exit codes and only runs allow-listed commands', async () => {
    const r = await run({}, [
      crit('c1', { kind: 'command', command: 'node', args: ['-e', 'process.exit(0)'] }),
      crit('c2', { kind: 'command', command: 'node', args: ['-e', 'process.exit(3)'] }),
      crit('c3', { kind: 'command', command: 'powershell', args: ['-c', 'echo hi'] }),
    ]);
    expect(r.results.map((x) => x.status)).toEqual(['pass', 'fail', 'error']);
    expect(r.results[2]!.message).toMatch(/not allowed/);
  });

  it('does not pass API keys to the child', async () => {
    process.env.TAIYI_TEST_SECRET = 'sk-should-not-leak';
    try {
      const r = await run({}, [
        crit('c1', { kind: 'command', command: 'node', args: ['-e', 'process.exit(process.env.TAIYI_TEST_SECRET ? 1 : 0)'] }),
      ]);
      expect(r.results[0]!.status).toBe('pass');
    } finally {
      delete process.env.TAIYI_TEST_SECRET;
    }
  });

  it('times out as an error', async () => {
    const r = await run({}, [crit('c1', { kind: 'command', command: 'node', args: ['-e', 'setTimeout(()=>{},10000)'], timeoutMs: 300 })]);
    expect(r.results[0]!.status).toBe('error');
    expect(r.results[0]!.message).toMatch(/timed out/);
  });
});

describe('verify: confinement', () => {
  it('code run by a check cannot read or write outside its copy, nor start processes', async () => {
    const s = setup();
    writeFileSync(join(s.root, 'secret.txt'), 'top secret');
    const outside = JSON.stringify(join(s.root, 'secret.txt'));
    const criteria = [
      crit('read', { kind: 'command', command: 'node', args: ['-e', `require('fs').readFileSync(${outside})`] }),
      crit('write', { kind: 'command', command: 'node', args: ['-e', `require('fs').writeFileSync(${JSON.stringify(join(s.root, 'evil.txt'))}, 'x')`] }),
      crit('spawn', { kind: 'command', command: 'node', args: ['-e', `require('child_process').execSync('whoami')`] }),
      crit('inside', { kind: 'command', command: 'node', args: ['-e', `require('fs').writeFileSync('ok.txt', 'x')`] }),
    ];
    const r = await verify({ taskId: 'T1', attempt: 1, ...s, criteria, fixtures: [], commandAllowlist: ['node'] });
    expect(r.results.map((x) => x.status)).toEqual(['fail', 'fail', 'fail', 'pass']);
    expect(JSON.stringify(r.results[0]!.actual)).toContain('ERR_ACCESS_DENIED');
  });

  it('refuses node options that would loosen the permission model', async () => {
    const r = await run({}, [
      crit('c1', { kind: 'command', command: 'node', args: ['--allow-fs-read=*', '-e', '0'] }),
      crit('c2', { kind: 'command', command: 'node', args: ['--import', 'x', '-e', '0'] }),
    ]);
    expect(r.results.map((x) => x.status)).toEqual(['error', 'error']);
    expect(r.results[0]!.message).toMatch(/not allowed/);
  });
});

describe('verify: function_cases', () => {
  const check = { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases };

  it('passes a correct TypeScript implementation', async () => {
    const r = await run({ 'src/slugify.ts': SLUGIFY_OK }, [crit('c1', check)]);
    expect(r.results[0]).toMatchObject({ status: 'pass', message: '3/3 cases pass' });
    expect(r.passed).toBe(true);
  });

  it('reports the first failing case with expected and actual', async () => {
    const r = await run({ 'src/slugify.ts': SLUGIFY_BUGGY }, [crit('c1', check)]);
    const res = r.results[0]!;
    expect(res.status).toBe('fail');
    expect(res.expected).toBe('多余-空格');
    expect(res.actual).toBe('多余--空格');
    expect(res.message).toMatch(/1\/3 cases pass; case 2/);
  });

  it('checks "must throw" cases', async () => {
    const mod = `export function parse(s: string): number { if (!/^\\d+$/.test(s)) throw new Error('bad'); return Number(s); }`;
    const cases = [
      { args: ['12'], expected: 12 },
      { args: ['x'], expected: null, throws: true },
    ];
    const ok = await run({ 'p.ts': mod }, [crit('c1', { kind: 'function_cases', module: 'p.ts', export: 'parse', cases })]);
    expect(ok.results[0]).toMatchObject({ status: 'pass', message: '2/2 cases pass' });
    const lenient = `export function parse(s: string): number { return Number(s); }`;
    const bad = await run({ 'p.ts': lenient }, [crit('c1', { kind: 'function_cases', module: 'p.ts', export: 'parse', cases })]);
    expect(bad.results[0]!.status).toBe('fail');
    expect(bad.results[0]!.message).toMatch(/case 2 parse\("x"\) returned NaN, expected it to throw/);
  });

  it('fails cleanly on a missing export or a missing module', async () => {
    const r = await run({ 'src/slugify.ts': 'export const x = 1;' }, [crit('c1', check), crit('c2', { ...check, module: 'src/nope.ts' })]);
    expect(r.results[0]).toMatchObject({ status: 'fail' });
    expect(r.results[0]!.message).toMatch(/not a function/);
    expect(r.results[1]).toMatchObject({ status: 'fail' });
  });
});

describe('verify: the exam cannot be edited by the examinee', () => {
  it('re-materialises fixtures over whatever yang left in the workspace', async () => {
    // The exam: a test script that checks slugify. Yang "fixed" it to always succeed.
    const exam = `import { slugify } from './src/slugify.ts';\nprocess.exit(slugify('A -- B') === 'a-b' ? 0 : 1);\n`;
    const tampered = 'process.exit(0);\n';
    const s = setup({ 'src/slugify.ts': SLUGIFY_BUGGY, 'exam.mjs': tampered });
    const criteria = [crit('c1', { kind: 'command', command: 'node', args: ['exam.mjs'] })];
    const r = await verify({ taskId: 'T1', attempt: 1, ...s, criteria, fixtures: [{ path: 'exam.mjs', content: exam }], commandAllowlist: ['node'] });
    expect(r.results[0]!.status).toBe('fail');
    // yang's workspace itself is untouched; verify works on a copy
    expect(readFileSync(join(s.workspace, 'exam.mjs'), 'utf8')).toBe(tampered);
  });
});

describe('verify: summary', () => {
  it('unverifiable criteria pass through and an all-unverifiable report is not "passed"', async () => {
    const r = await run({}, [crit('c1', { kind: 'unverifiable', reason: 'tone is subjective' })]);
    expect(r.results[0]).toMatchObject({ status: 'unverifiable', message: 'tone is subjective' });
    expect(r.passed).toBe(false);
  });

  it('P7: same workspace + same checks => same results', async () => {
    const files = { 'src/slugify.ts': SLUGIFY_BUGGY, 'a.json': '{"n":1}' };
    const criteria = [
      crit('c1', { kind: 'file_exists', path: 'src/slugify.ts' }),
      crit('c2', { kind: 'json_schema', path: 'a.json', schema: { type: 'object' } }),
      crit('c3', { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases }),
    ];
    const a = await run(files, criteria);
    const b = await run(files, criteria);
    expect(a.results).toEqual(b.results);
  });
});
