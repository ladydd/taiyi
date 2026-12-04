/*
 * Runs a migration module in a worker: no DOM, no access to the page. It imports the code, runs
 * migrate twice on fresh copies of the snapshot and once on the open example, and posts the plain
 * results back. Everything is judged on the page side, outside the code under test.
 */

interface Job {
  code: string;
  snapshot: unknown;
  example: unknown;
}

// typed by hand: the project's lib is DOM, and a worker's postMessage takes no target origin
const post = (m: unknown) => (self as unknown as { postMessage(m: unknown): void }).postMessage(m);

self.onmessage = async (e: MessageEvent<Job>) => {
  const { code, snapshot, example } = e.data;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try {
    const mod = (await import(/* @vite-ignore */ url)) as { migrate?: unknown };
    if (typeof mod.migrate !== 'function') throw new Error('the module does not export a function named migrate');
    const migrate = mod.migrate as (x: unknown) => unknown;
    const started = performance.now();
    const a = migrate(structuredClone(snapshot));
    const b = migrate(structuredClone(snapshot));
    const ms = performance.now() - started;
    let ex: unknown;
    let exEmpty: unknown;
    try {
      ex = migrate(structuredClone(example));
      exEmpty = migrate({ customers: [], orders: [] });
    } catch (err) {
      ex = { threw: String((err as Error)?.message ?? err) };
    }
    // structured clone strips anything that is not plain data, so the page receives values, not code
    post({ ok: true, a: JSON.parse(JSON.stringify(a ?? null)), b: JSON.parse(JSON.stringify(b ?? null)), ex: JSON.parse(JSON.stringify(ex ?? null)), exEmpty: JSON.parse(JSON.stringify(exEmpty ?? null)), ms });
  } catch (err) {
    post({ ok: false, error: String((err as Error)?.message ?? err) });
  } finally {
    URL.revokeObjectURL(url);
  }
};
