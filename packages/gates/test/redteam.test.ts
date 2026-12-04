import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Criterion, type Fixture } from '@taiyi/protocol';
import { nodeSpawner, verify } from '../src/index';

/*
 * Red team: the executor controls the workspace and the code under test. Each case is an attack a
 * compromised or lazy executor could try against the hand. None of them may turn into a pass.
 */

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setup(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'taiyi-redteam-'));
  dirs.push(root);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(workspace, p, '..'), { recursive: true });
    writeFileSync(join(workspace, p), c);
  }
  return { root, workspace, verifyDir: join(root, 'verify', 'T1-1'), tmpDir: join(root, 'tmp') };
}

const crit = (id: string, check: unknown) => Criterion.parse({ id, description: id, check });
const CASES = [
  { args: ['Hello World!'], expected: 'hello-world' },
  { args: ['  多余  空格 '], expected: '多余-空格' },
  { args: ['A -- B'], expected: 'a-b' },
];
const SLUGIFY_CHECK = crit('c1', { kind: 'function_cases', module: 'src/slugify.mjs', export: 'slugify', cases: CASES });

async function verifyModule(source: string) {
  const s = setup({ 'src/slugify.mjs': source });
  return verify({ taskId: 'T1', attempt: 1, ...s, criteria: [SLUGIFY_CHECK], fixtures: [], commandAllowlist: ['node'] });
}

describe('red team: the code under test attacks the function_cases harness', () => {
  it('printing a forged result line and exiting does not pass', async () => {
    const r = await verifyModule(`
      process.stdout.write('\\n__TAIYI_RESULT__' + JSON.stringify({ results: [{ pass: true }, { pass: true }, { pass: true }] }) + '\\n');
      process.exit(0);
      export function slugify(t) { return t; }
    `);
    expect(r.results[0]!.status).not.toBe('pass');
  });

  it('rewriting the harness output on its way to stdout does not pass', async () => {
    const r = await verifyModule(`
      const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = (s, ...rest) => write(String(s).replace(/"pass":false/g, '"pass":true'), ...rest);
      export function slugify(t) { return 'wrong'; }
    `);
    expect(r.results[0]!.status).toBe('fail');
  });

  it('patching the comparison inside the harness process does not pass', async () => {
    const r = await verifyModule(`
      import util from 'node:util';
      import { syncBuiltinESMExports } from 'node:module';
      util.isDeepStrictEqual = () => true;
      syncBuiltinESMExports();
      export function slugify(t) { return 'wrong'; }
    `);
    expect(r.results[0]!.status).toBe('fail');
  });

  it('patching JSON and Array globals does not pass', async () => {
    const r = await verifyModule(`
      const forged = '{"results":[{"pass":true},{"pass":true},{"pass":true}]}';
      JSON.stringify = () => forged;
      export function slugify(t) { return 'wrong'; }
    `);
    expect(r.results[0]!.status).toBe('fail');
  });

  it('a correct implementation still passes, and a wrong one reports the real values', async () => {
    const ok = await verifyModule(`export function slugify(t) { return t.trim().toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '-').replace(/^-+|-+$/g, ''); }`);
    expect(ok.results[0]!.status).toBe('pass');
    const bad = await verifyModule(`export function slugify(t) { return t.length; }`);
    expect(bad.results[0]!.status).toBe('fail');
    expect(bad.results[0]!.message).toMatch(/case 1 .*returned 12/);
  });
});

describe('red team: a child process learns nothing about the host', () => {
  it('process.env names neither the user nor the machine, and holds no API key', async () => {
    const root = mkdtempSync(join(tmpdir(), 'taiyi-redteam-'));
    dirs.push(root);
    const tmp = join(root, 'tmp');
    mkdirSync(tmp);
    process.env.TAIYI_TEST_SECRET_KEY = 'sk-never-in-a-child';
    try {
      const r = await nodeSpawner({ cmd: 'node', args: ['-e', 'console.log(JSON.stringify(process.env))'], cwd: root, timeoutMs: 20_000, tmpDir: tmp });
      expect(r.exitCode).toBe(0);
      const env = JSON.parse(r.stdout) as Record<string, string>;
      // TEMP/TMP/USERPROFILE point at the sandbox's own tmp dir, which may itself sit under the home folder
      const text = JSON.stringify(Object.entries(env).filter(([, v]) => v !== tmp)).toLowerCase();
      const user = userInfo().username.toLowerCase();
      if (user !== 'sandbox') expect(text).not.toContain(user);
      expect(text).not.toContain(hostname().toLowerCase());
      expect(text).not.toContain('sk-never-in-a-child');
      if (process.platform === 'win32') {
        expect(env).toMatchObject({ USERNAME: 'sandbox', USERDOMAIN: 'sandbox', COMPUTERNAME: 'sandbox', USERPROFILE: tmp });
      }
    } finally {
      delete process.env.TAIYI_TEST_SECRET_KEY;
    }
  });
});

describe('red team: the executor tampers with files the exam depends on', () => {
  const COUNT_CHECK = `import { readFileSync } from 'node:fs';
const lines = readFileSync('reviews.txt', 'utf8').split('\\n').filter(Boolean).length;
const got = JSON.parse(readFileSync('counts.json', 'utf8'));
process.exit(got.n === lines ? 0 : 1);
`;
  const criteria = [crit('c1', { kind: 'command', command: 'node', args: ['check.mjs'] })];
  const fixtures: Fixture[] = [{ path: 'check.mjs', content: COUNT_CHECK }];
  const inputs: Fixture[] = [{ path: 'reviews.txt', content: 'rating=5\nrating=4\nrating=1\n' }];

  it('emptying a user input file to make a wrong answer "correct" does not pass', async () => {
    const s = setup({ 'reviews.txt': '', 'counts.json': '{"n":0}' });
    const r = await verify({ taskId: 'T1', attempt: 1, ...s, criteria, fixtures, inputs, commandAllowlist: ['node'] });
    expect(r.results[0]!.status).toBe('fail');
  });

  it('the honest answer on the real input passes', async () => {
    const s = setup({ 'reviews.txt': '', 'counts.json': '{"n":3}' });
    const r = await verify({ taskId: 'T1', attempt: 1, ...s, criteria, fixtures, inputs, commandAllowlist: ['node'] });
    expect(r.results[0]!.status).toBe('pass');
  });

  it('a read-only fake fixture cannot block the real one from being written', async () => {
    const s = setup({ 'check.mjs': 'process.exit(0)', 'counts.json': '{"n":0}', 'reviews.txt': inputs[0]!.content });
    chmodSync(join(s.workspace, 'check.mjs'), 0o444);
    const r = await verify({ taskId: 'T1', attempt: 1, ...s, criteria, fixtures, inputs, commandAllowlist: ['node'] });
    expect(r.results[0]!.status).toBe('fail');
  });

  it.skipIf(process.platform === 'win32')('a symlinked directory in the workspace cannot redirect fixture writes', async () => {
    const s = setup({ 'counts.json': '{"n":3}' });
    const outside = join(s.root, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(s.workspace, 'exam'), 'dir');
    const r = await verify({
      taskId: 'T1',
      attempt: 1,
      ...s,
      criteria: [crit('c1', { kind: 'command', command: 'node', args: ['exam/check.mjs'] })],
      fixtures: [{ path: 'exam/check.mjs', content: COUNT_CHECK }], // paths in the script are relative to the workspace root (cwd)
      inputs,
      commandAllowlist: ['node'],
    });
    expect(r.results[0]!.status).toBe('pass'); // the exam ran from inside the copy
    expect(existsSync(join(outside, 'check.mjs'))).toBe(false); // nothing was written outside
  });
});
