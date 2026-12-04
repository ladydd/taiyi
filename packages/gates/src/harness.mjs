// function_cases harness. Runs in a confined child process; .ts modules load through Node's type stripping.
//
// The module under test runs in this same process and can tamper with anything here once it is
// imported, so this harness decides nothing. It only calls the function and reports what came back;
// the parent process compares with the expected values, which are never sent here.
// The report line carries a one-time nonce read from stdin before the module is imported. stdin is
// consumed by then, so the module cannot learn the nonce and print a result line of its own.
//
// Input on stdin:  { nonce, modulePath, exportName, args: unknown[][] }
// Output on stdout: one line "__TAIYI_RESULT__<nonce><json>"; json = { results: [{ value } | { threw }] } or { fatal }.
import { pathToFileURL } from 'node:url';

// Bound before the module is imported, so later patches of these globals do not reach the report.
const stringify = JSON.stringify;
const parse = JSON.parse;
const write = process.stdout.write.bind(process.stdout);
const isArray = Array.isArray;
const getProto = Object.getPrototypeOf;
const ObjectProto = Object.prototype;
const ownKeys = Object.keys;
const DateCtor = Date;
const MARK = '__TAIYI_RESULT__';

/**
 * Encode a return value as JSON without losing what deep equality cares about: undefined, NaN,
 * -0, bigint, Date, and objects that are not plain (class instances, null prototype, functions).
 * Plain objects are wrapped so a key named "$t" can never be mistaken for a tag.
 */
function enc(v, seen) {
  if (v === undefined) return { $t: 'u' };
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== v || v === Infinity || v === -Infinity || (v === 0 && 1 / v < 0) ? { $t: 'n', v: v === 0 ? '-0' : String(v) } : v;
  if (typeof v === 'bigint') return { $t: 'b', v: String(v) };
  if (typeof v !== 'object') return { $t: 'x', v: typeof v };
  if (seen.includes(v)) return { $t: 'x', v: 'circular' };
  const next = [...seen, v];
  if (isArray(v)) {
    const out = [];
    for (let i = 0; i < v.length; i++) out[i] = enc(v[i], next);
    return out;
  }
  if (v instanceof DateCtor) return { $t: 'd', v: v.getTime() };
  if (getProto(v) !== ObjectProto) return { $t: 'x', v: v.constructor && typeof v.constructor.name === 'string' ? v.constructor.name : 'object' };
  const o = {};
  for (const k of ownKeys(v)) o[k] = enc(v[k], next);
  return { $t: 'o', v: o };
}

function message(e) {
  try {
    return e instanceof Error ? String(e.message) : String(e);
  } catch {
    return 'an unprintable error';
  }
}

let nonce = '';
function report(out) {
  let json;
  try {
    json = stringify(out);
  } catch (e) {
    json = stringify({ fatal: `could not encode the results: ${message(e)}` });
  }
  write(`\n${MARK}${nonce}${json}\n`);
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const input = parse(raw);
  nonce = input.nonce;
  let mod;
  try {
    mod = await import(pathToFileURL(input.modulePath).href);
  } catch (e) {
    return { fatal: `could not import module: ${message(e)}` };
  }
  const fn = mod[input.exportName];
  if (typeof fn !== 'function') {
    return { fatal: `export "${input.exportName}" is not a function (found ${typeof fn}); exports: ${ownKeys(mod).join(', ') || '(none)'}` };
  }
  const results = [];
  const all = input.args;
  for (let i = 0; i < all.length; i++) {
    try {
      results[i] = { value: enc(await fn(...all[i]), []) };
    } catch (e) {
      results[i] = { threw: message(e) };
    }
  }
  return { results };
}

main().then(report, (e) => report({ fatal: message(e) }));
