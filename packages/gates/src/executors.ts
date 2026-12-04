import { randomBytes } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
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

/** A value the harness could not express as JSON (class instance, function, circular…). Never equal to an expected value. */
class Opaque {
  constructor(readonly what: string) {}
}

/** Decode one value from the harness encoding (see harness.mjs). Throws on anything malformed. */
function decodeValue(x: unknown): unknown {
  if (x === null || typeof x === 'string' || typeof x === 'boolean' || typeof x === 'number') return x;
  if (Array.isArray(x)) return x.map(decodeValue);
  if (typeof x !== 'object') throw new Error('malformed value');
  const t = (x as { $t?: unknown }).$t;
  const v = (x as { v?: unknown }).v;
  switch (t) {
    case 'u':
      return undefined;
    case 'n':
      if (typeof v !== 'string') throw new Error('malformed number');
      return v === '-0' ? -0 : Number(v);
    case 'b':
      if (typeof v !== 'string' || !/^-?\d+$/.test(v)) throw new Error('malformed bigint');
      return BigInt(v);
    case 'd':
      if (typeof v !== 'number') throw new Error('malformed date');
      return new Date(v);
    case 'x':
      return new Opaque(typeof v === 'string' ? v : 'value');
    case 'o': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('malformed object');
      const out: Record<string, unknown> = {};
      for (const [k, w] of Object.entries(v)) out[k] = decodeValue(w);
      return out;
    }
    default:
      throw new Error('malformed value');
  }
}

/** JSON-friendly form of a decoded value, for messages and the verify report. */
function display(v: unknown): unknown {
  return JSON.parse(
    JSON.stringify(v, (_k, x: unknown) =>
      x === undefined ? '__undefined__'
      : typeof x === 'bigint' ? `${x}n`
      : typeof x === 'number' && !Number.isFinite(x) ? String(x)
      : x instanceof Opaque ? `[${x.what}]`
      : x,
    ) ?? 'null',
  );
}

type HarnessResult = { value: unknown } | { threw: string };

function parseHarnessReport(stdout: string, nonce: string, expectedCount: number): { fatal: string } | { results: HarnessResult[] } | { error: string } {
  const prefix = MARK + nonce;
  const lines = stdout.split('\n').filter((l) => l.startsWith(prefix));
  if (lines.length === 0) return { error: 'harness produced no result' };
  if (lines.length > 1) return { error: 'harness produced more than one result' };
  let raw: unknown;
  try {
    raw = JSON.parse(lines[0]!.slice(prefix.length));
  } catch {
    return { error: 'harness result is not valid JSON' };
  }
  const o = raw as { fatal?: unknown; results?: unknown };
  if (typeof o.fatal === 'string') return { fatal: o.fatal };
  if (!Array.isArray(o.results) || o.results.length !== expectedCount) return { error: `harness reported ${Array.isArray(o.results) ? o.results.length : 'no'} results for ${expectedCount} cases` };
  const results: HarnessResult[] = [];
  for (const r of o.results as unknown[]) {
    if (r && typeof r === 'object' && typeof (r as { threw?: unknown }).threw === 'string') results.push({ threw: (r as { threw: string }).threw });
    else if (r && typeof r === 'object' && 'value' in r) {
      try {
        results.push({ value: decodeValue((r as { value: unknown }).value) });
      } catch (e) {
        return { error: `harness result is malformed: ${(e as Error).message}` };
      }
    } else return { error: 'harness result is malformed' };
  }
  return { results };
}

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
  // It gets the arguments only. The expected values stay here, and so does the comparison:
  // the code under test shares the harness process and could tamper with anything decided there.
  const nonce = randomBytes(16).toString('hex');
  const r = await ctx.spawner({
    cmd: 'node',
    args: [HARNESS],
    cwd: ctx.dir,
    timeoutMs: c.timeoutMs,
    tmpDir: ctx.tmpDir,
    confine: { read: [ctx.dir, dirname(HARNESS)], write: [ctx.tmpDir] },
    stdin: JSON.stringify({ nonce, modulePath, exportName: c.export, args: c.cases.map((x) => x.args) }),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
  if (r.error) return { status: 'error', message: `could not start the harness: ${r.error}` };
  if (r.timedOut) return { status: 'error', message: `timed out after ${c.timeoutMs} ms` };
  if (r.aborted) return { status: 'error', message: 'aborted' };
  const out = parseHarnessReport(r.stdout, nonce, c.cases.length);
  if ('error' in out) return { status: 'error', message: `${out.error} (exit ${r.exitCode}): ${tail(r.stderr, 600)}` };
  if ('fatal' in out) return { status: 'fail', message: out.fatal };

  const verdicts = out.results.map((res, i) => {
    const cs = c.cases[i]!;
    const threw = 'threw' in res;
    return cs.throws ? threw : !threw && isDeepStrictEqual(res.value, cs.expected);
  });
  const failed = verdicts.indexOf(false);
  const passCount = verdicts.filter(Boolean).length;
  if (failed === -1) return { status: 'pass', message: `${passCount}/${verdicts.length} cases pass` };
  const f = out.results[failed]!;
  const cs = c.cases[failed]!;
  const call = `${c.export}(${cs.args.map((a) => JSON.stringify(a)).join(', ')})`;
  const actual = 'threw' in f ? { threw: f.threw } : display(f.value);
  const shown = 'value' in f && typeof f.value === 'number' && !Number.isFinite(f.value) ? String(f.value) : JSON.stringify(actual);
  const what =
    'threw' in f ? `threw "${f.threw}"`
    : cs.throws ? `returned ${shown}, expected it to throw`
    : `returned ${shown}, expected ${JSON.stringify(cs.expected)}`;
  return {
    status: 'fail',
    expected: cs.throws ? { throws: true } : cs.expected,
    actual,
    message: `${passCount}/${verdicts.length} cases pass; case ${failed + 1} ${call} ${what}`,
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
