// function_cases harness. Runs in a child process (with tsx loaded so .ts modules import).
// Input on stdin: { modulePath, exportName, cases: [{ args, expected }] }
// Output: one line "__TAIYI_RESULT__<json>" on stdout. Anything else the module prints is ignored.
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const MARK = '__TAIYI_RESULT__';

function safe(v) {
  try {
    return JSON.parse(JSON.stringify(v, (_k, x) => (x === undefined ? '__undefined__' : typeof x === 'bigint' ? `${x}n` : x)));
  } catch {
    return String(v);
  }
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const { modulePath, exportName, cases } = JSON.parse(raw);
  let mod;
  try {
    mod = await import(pathToFileURL(modulePath).href);
  } catch (e) {
    return { fatal: `could not import module: ${e instanceof Error ? e.message : String(e)}` };
  }
  const fn = mod[exportName];
  if (typeof fn !== 'function') {
    return { fatal: `export "${exportName}" is not a function (found ${typeof fn}); exports: ${Object.keys(mod).join(', ') || '(none)'}` };
  }
  const results = [];
  for (const c of cases) {
    try {
      const actual = await fn(...c.args);
      // a case that expects a throw fails when the call returns normally
      results.push({ pass: c.throws ? false : isDeepStrictEqual(actual, c.expected), actual: safe(actual) });
    } catch (e) {
      results.push({ pass: c.throws === true, threw: e instanceof Error ? e.message : String(e) });
    }
  }
  return { results };
}

main()
  .then((out) => {
    process.stdout.write(`\n${MARK}${JSON.stringify(out)}\n`);
  })
  .catch((e) => {
    process.stdout.write(`\n${MARK}${JSON.stringify({ fatal: String(e) })}\n`);
  });
