import { EXAMPLE, EXAMPLE_OUT } from '@taiyi/app-migrate/demo';
import { checkInvariants, type InvariantResult } from '@taiyi/app-migrate/invariants';
import { snapshot } from '@taiyi/app-migrate/scenario';

/*
 * The hand, in the browser: run the code in a worker (with a time limit), then judge the plain
 * results here, with the open example and the six sealed invariants.
 */

export type Snapshot = ReturnType<typeof snapshot>;

export interface HandReport {
  ok: boolean;
  error?: string;
  ms?: number;
  /** the open example: the executor can see this one */
  example: { ok: boolean; detail: string };
  invariants: InvariantResult[];
  /** what the migration returned, for the data explorer */
  after?: { customers: Record<string, unknown>[]; orders: Record<string, unknown>[] };
  passed: boolean;
}

const sameJson = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

export function runHand(code: string, snap: Snapshot, timeoutMs = 4000): Promise<HandReport> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const fail = (error: string): HandReport => ({
      ok: false,
      error,
      example: { ok: false, detail: error },
      invariants: checkInvariants(snap, null, null),
      passed: false,
    });
    const timer = setTimeout(() => {
      worker.terminate();
      resolve(fail(`stopped after ${timeoutMs / 1000} s: the migration did not finish`));
    }, timeoutMs);
    worker.onmessage = (e: MessageEvent<{ ok: boolean; error?: string; a?: unknown; b?: unknown; ex?: unknown; exEmpty?: unknown; ms?: number }>) => {
      clearTimeout(timer);
      worker.terminate();
      const m = e.data;
      if (!m.ok) return resolve(fail(m.error ?? 'the migration failed'));
      const exOk = sameJson(m.ex, EXAMPLE_OUT) && sameJson(m.exEmpty, { customers: [], orders: [] });
      const invariants = checkInvariants(snap, m.a, m.b);
      const after = m.a && typeof m.a === 'object' ? (m.a as HandReport['after']) : undefined;
      resolve({
        ok: true,
        ms: m.ms,
        example: { ok: exOk, detail: exOk ? '2/2 cases pass' : `got ${JSON.stringify(m.ex).slice(0, 240)}` },
        invariants,
        ...(after ? { after } : {}),
        passed: exOk && invariants.every((i) => i.ok),
      });
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(fail(e.message || 'the migration could not be loaded'));
    };
    worker.postMessage({ code, snapshot: snap, example: EXAMPLE });
  });
}
