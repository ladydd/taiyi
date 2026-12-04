import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Check, CheckKind, CriterionStatus } from '@taiyi/protocol';
import { unsafeNodeArgs } from '@taiyi/protocol';
import type { Spawner } from './spawn';

export interface CheckContext {
  dir: string;
  commandAllowlist: readonly string[];
  spawner: Spawner;
  tmpDir: string;
  signal?: AbortSignal;
}

export interface CheckOutcome {
  status: Exclude<CriterionStatus, 'unverifiable'>;
  expected?: unknown;
  actual?: unknown;
  message: string;
}

type Executor<K extends CheckKind> = (check: Extract<Check, { kind: K }>, ctx: CheckContext) => Promise<CheckOutcome>;

/** Defence in depth: the protocol already rejects escaping paths, but never trust a single layer. */
function inside(dir: string, rel: string): string | null {
  const root = realpathSync(dir);
  const full = resolve(root, rel);
  const ok = process.platform === 'win32' ? (full + sep).toLowerCase().startsWith((root + sep).toLowerCase()) : (full + sep).startsWith(root + sep);
  return ok ? full : null;
}

function tail(s: string, n = 1500): string {
  return s.length > n ? `…${s.slice(-n)}` : s;
}

const fileExists: Executor<'file_exists'> = async (c, ctx) => {
  const p = inside(ctx.dir, c.path);
  if (!p) return { status: 'error', message: `path escapes the workspace: ${c.path}` };
  try {
    const st = statSync(p);
    return st.isFile()
      ? { status: 'pass', message: `${c.path} exists` }
      : { status: 'fail', expected: 'a file', actual: 'a directory', message: `${c.path} is not a file` };
  } catch {
    return { status: 'fail', expected: 'file exists', actual: 'missing', message: `${c.path} does not exist` };
  }
};

function readText(ctx: CheckContext, rel: string): { text: string } | CheckOutcome {
  const p = inside(ctx.dir, rel);
  if (!p) return { status: 'error', message: `path escapes the workspace: ${rel}` };
  try {
    return { text: readFileSync(p, 'utf8') };
  } catch {
    return { status: 'fail', expected: 'file exists', actual: 'missing', message: `${rel} does not exist` };
  }
}

const fileMatches: Executor<'file_matches'> = async (c, ctx) => {
  const r = readText(ctx, c.path);
  if ('status' in r) return r;
  let re: RegExp;
  try {
    re = new RegExp(c.pattern, c.flags ?? '');
  } catch (e) {
    return { status: 'error', message: `invalid regular expression: ${(e as Error).message}` };
  }
  return re.test(r.text)
    ? { status: 'pass', message: `${c.path} matches /${c.pattern}/${c.flags ?? ''}` }
    : { status: 'fail', expected: `/${c.pattern}/${c.flags ?? ''}`, actual: tail(r.text, 300), message: `${c.path} does not match` };
};

type AjvLike = { compile(schema: object): ((data: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null } };
let ajvInstance: AjvLike | undefined;
async function ajv(): Promise<AjvLike> {
  if (!ajvInstance) {
    const mod = (await import('ajv')) as unknown as { default?: new (o: object) => AjvLike } & (new (o: object) => AjvLike);
    const Ctor = (mod.default ?? mod) as new (o: object) => AjvLike;
    ajvInstance = new Ctor({ strict: false, allErrors: false });
  }
  return ajvInstance;
}

const jsonSchema: Executor<'json_schema'> = async (c, ctx) => {
  const r = readText(ctx, c.path);
  if ('status' in r) return r;
  let data: unknown;
  try {
    data = JSON.parse(r.text);
  } catch (e) {
    return { status: 'fail', expected: 'valid JSON', actual: tail(r.text, 300), message: `${c.path} is not valid JSON: ${(e as Error).message}` };
  }
  let validate: ReturnType<AjvLike['compile']>;
  try {
    validate = (await ajv()).compile(c.schema);
  } catch (e) {
    return { status: 'error', message: `the schema itself is invalid: ${(e as Error).message}` };
  }
  if (validate(data)) return { status: 'pass', message: `${c.path} conforms to the schema` };
  const first = validate.errors?.[0];
  return {
    status: 'fail',
    expected: 'conforms to schema',
    actual: first ? `${first.instancePath || '(root)'} ${first.message ?? ''}`.trim() : 'does not conform',
    message: `${c.path} does not conform to the schema`,
  };
};

const command: Executor<'command'> = async (c, ctx) => {
  if (!ctx.commandAllowlist.includes(c.command)) {
    return { status: 'error', message: `command "${c.command}" is not allowed; allowed: ${ctx.commandAllowlist.join(', ') || '(none)'}` };
  }
  const unsafe = c.command === 'node' ? unsafeNodeArgs(c.args) : [];
  if (unsafe.length) return { status: 'error', message: `node options not allowed in checks: ${unsafe.join(' ')}` };
  const r = await ctx.spawner({
    cmd: c.command,
    args: c.args,
    cwd: ctx.dir,
    timeoutMs: c.timeoutMs,
    tmpDir: ctx.tmpDir,
    confine: { read: [ctx.dir], write: [ctx.dir, ctx.tmpDir] },
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
  if (r.error) return { status: 'error', message: `could not start "${c.command}": ${r.error}` };
  if (r.timedOut) return { status: 'error', message: `timed out after ${c.timeoutMs} ms` };
  if (r.aborted) return { status: 'error', message: 'aborted' };
  const actual = { exitCode: r.exitCode, stdout: tail(r.stdout), stderr: tail(r.stderr) };
  return r.exitCode === c.expectExitCode
    ? { status: 'pass', expected: { exitCode: c.expectExitCode }, actual, message: `exit code ${r.exitCode}` }
    : { status: 'fail', expected: { exitCode: c.expectExitCode }, actual, message: `exit code ${r.exitCode}, expected ${c.expectExitCode}` };
};

const HARNESS = fileURLToPath(new URL('./harness.mjs', import.meta.url));
const MARK = '__TAIYI_RESULT__';

const functionCases: Executor<'function_cases'> = async (c, ctx) => {
  const modulePath = inside(ctx.dir, c.module);
  if (!modulePath) return { status: 'error', message: `path escapes the workspace: ${c.module}` };
  try {
    statSync(modulePath);
  } catch {
    return { status: 'fail', expected: 'module exists', actual: 'missing', message: `${c.module} does not exist` };
  }
  // .ts modules load through Node's built-in type stripping (erasable TypeScript syntax only).
  // The harness runs confined: it may read the verify copy and itself, and write nowhere but tmp.
  const r = await ctx.spawner({
    cmd: 'node',
    args: [HARNESS],
    cwd: ctx.dir,
    timeoutMs: c.timeoutMs,
    tmpDir: ctx.tmpDir,
    confine: { read: [ctx.dir, dirname(HARNESS)], write: [ctx.tmpDir] },
    stdin: JSON.stringify({ modulePath, exportName: c.export, cases: c.cases }),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
  if (r.error) return { status: 'error', message: `could not start the harness: ${r.error}` };
  if (r.timedOut) return { status: 'error', message: `timed out after ${c.timeoutMs} ms` };
  if (r.aborted) return { status: 'error', message: 'aborted' };
  const line = r.stdout.split('\n').find((l) => l.startsWith(MARK));
  if (!line) return { status: 'error', message: `harness produced no result (exit ${r.exitCode}): ${tail(r.stderr, 600)}` };
  const out = JSON.parse(line.slice(MARK.length)) as {
    fatal?: string;
    results?: { pass: boolean; actual?: unknown; threw?: string }[];
  };
  if (out.fatal) return { status: 'fail', message: out.fatal };
  const results = out.results ?? [];
  const failed = results.findIndex((x) => !x.pass);
  if (failed === -1) return { status: 'pass', message: `${results.length}/${results.length} cases pass` };
  const f = results[failed]!;
  const cs = c.cases[failed]!;
  const passCount = results.filter((x) => x.pass).length;
  const call = `${c.export}(${cs.args.map((a) => JSON.stringify(a)).join(', ')})`;
  const what = cs.throws
    ? `returned ${JSON.stringify(f.actual)}, expected it to throw`
    : f.threw !== undefined
      ? `threw "${f.threw}"`
      : `returned ${JSON.stringify(f.actual)}, expected ${JSON.stringify(cs.expected)}`;
  return {
    status: 'fail',
    expected: cs.throws ? { throws: true } : cs.expected,
    actual: f.threw !== undefined ? { threw: f.threw } : f.actual,
    message: `${passCount}/${results.length} cases pass; case ${failed + 1} ${call} ${what}`,
  };
};

/** The executor registry. Keys mirror the protocol's Check union exactly. */
export const EXECUTORS: { [K in CheckKind]: Executor<K> } = {
  file_exists: fileExists,
  file_matches: fileMatches,
  json_schema: jsonSchema,
  command,
  function_cases: functionCases,
};

export async function runCheck(check: Check, ctx: CheckContext): Promise<CheckOutcome> {
  const exec = EXECUTORS[check.kind] as Executor<CheckKind>;
  try {
    return await exec(check as never, ctx);
  } catch (e) {
    return { status: 'error', message: `checker crashed: ${e instanceof Error ? e.message : String(e)}` };
  }
}
