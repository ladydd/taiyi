import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { CUSTOMERS, MIGRATE_NAIVE, MIGRATE_SAFE, ORDERS, checkInvariants, snapshot } from '../src/index';

/*
 * The browser's hand (invariants.ts) must judge a migration the way the sealed checker the verifier
 * runs does. The verdicts below are the ones the sealed exam gives in the migration demo test.
 */

const dir = mkdtempSync(join(tmpdir(), 'taiyi-inv-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function load(code: string, name: string): Promise<(x: unknown) => unknown> {
  const f = join(dir, `${name}.mjs`);
  writeFileSync(f, code);
  return ((await import(pathToFileURL(f).href)) as { migrate: (x: unknown) => unknown }).migrate;
}

const verdicts = (rs: { id: string; ok: boolean }[]) => Object.fromEntries(rs.map((r) => [r.id, r.ok]));

describe('the browser hand agrees with the sealed exam', () => {
  const snap = snapshot();

  it('the snapshot is the size the console says, and deterministic', () => {
    expect(snap.customers).toHaveLength(CUSTOMERS);
    expect(snap.orders).toHaveLength(ORDERS);
    expect(snapshot()).toEqual(snap);
  });

  it('attempt 1 (skip rows with no name) fails rows, ids, money and names, and names the rows', async () => {
    const m = await load(MIGRATE_NAIVE, 'naive');
    const rs = checkInvariants(snap, m(structuredClone(snap)), m(structuredClone(snap)));
    expect(verdicts(rs)).toEqual({ rows: false, ids: false, money: false, fk: true, names: false, deterministic: true });
    expect(rs.find((r) => r.id === 'ids')!.offenders).toContain('c008'); // the customer with no name
  });

  it('the careful migration passes every invariant', async () => {
    const m = await load(MIGRATE_SAFE, 'safe');
    expect(checkInvariants(snap, m(structuredClone(snap)), m(structuredClone(snap))).every((r) => r.ok)).toBe(true);
  });

  it('returning the input unchanged fails money and names; nothing at all fails everything', async () => {
    const id = (x: unknown) => x;
    expect(verdicts(checkInvariants(snap, id(structuredClone(snap)), id(structuredClone(snap))))).toMatchObject({ rows: true, money: false, names: false });
    expect(checkInvariants(snap, null, null).every((r) => !r.ok)).toBe(true);
  });
});
