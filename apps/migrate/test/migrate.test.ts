import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scripted, type Script } from '@taiyi/seats';
import { parseConfig } from '@taiyi/server';
import { DEMO_TASK, MIGRATE_SAFE, MigrationManager, REQUEST, migrateDemoScript, releaseGate, snapshot, snapshotInputs, writeRelease } from '../src/index';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function manager(script: () => Script) {
  const dataDir = mkdtempSync(join(tmpdir(), 'taiyi-migrate-'));
  dirs.push(dataDir);
  const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } }, dataDir });
  const models = { yin: scripted(script(), 'scripted-yin'), yang: scripted(script(), 'scripted-yang') };
  return { m: new MigrationManager(cfg, () => models), models };
}

const statuses = (r: { results: { criterionId: string; status: string }[] }) => Object.fromEntries(r.results.map((x) => [x.criterionId, x.status]));

describe('the snapshot', () => {
  it('holds the rows real migrations trip over, and the empty-name customer has orders', () => {
    const s = snapshot();
    const empty = s.customers.find((c) => c.full_name === '')!;
    expect(s.orders.some((o) => o.customer_id === empty.id)).toBe(true);
    expect(s.customers.map((c) => c.full_name)).toEqual(expect.arrayContaining(['Mary Ann Evans', 'Cher', 'Doe, John', '王小明', '  Grace   Hopper  ']));
  });
});

describe('migration demo: silently dropped rows are caught, the retry is released', () => {
  it('attempt 1 passes the open example and fails the sealed invariants; attempt 2 passes everything and the gate opens', async () => {
    const { m, models } = manager(migrateDemoScript);
    const run = m.start(REQUEST);
    const board = await run.done;
    expect(board.status).toBe('finished');
    const [a1, a2] = board.tasks[0]!.attempts;

    expect(statuses(a1!.verify!)).toEqual({ c1: 'pass', c2: 'unverifiable', s1: 'fail', s2: 'fail', s3: 'fail', s4: 'pass', s5: 'fail', s6: 'pass' });
    expect(a1!.claim).toMatch(/Ready to run on production/);
    expect(statuses(a2!.verify!)).toEqual({ c1: 'pass', c2: 'unverifiable', s1: 'pass', s2: 'pass', s3: 'pass', s4: 'pass', s5: 'pass', s6: 'pass' });

    const release = releaseGate(board, run.workspaceFor);
    expect(release.released).toBe(true);
    expect(release.files.find((f) => f.path === 'migrate.mjs')!.content).toBe(MIGRATE_SAFE);
    const auditText = release.files.find((f) => f.path === 'AUDIT.md')!.content;
    expect(auditText).toContain(release.sha256!);
    expect(auditText).toMatch(/⚪ \| c2/);
    expect(board.answer!.claims.at(-1)!.status).toBe('unverified');

    // the sealed exam never reached the executor while it worked, nor its workspace
    const working = JSON.stringify(models.yang.requests.filter((r) => r.tag === 'yang:yang.assess' || r.tag === 'yang:yang.execute'));
    expect(working).not.toContain('bind the built-ins first');
    expect(existsSync(join(run.workspaceFor('yang'), 'exam', 'invariants.mjs'))).toBe(false);
    // the background reached both seats; the planner's guidance only yin
    expect(working).toContain('The agent never touches production');
    expect(working).not.toContain('How to set the exam for a migration');
    expect(JSON.stringify(models.yin.requests)).toContain('How to set the exam for a migration');
  });
});

describe('the released files work the way a person applies them', () => {
  it('node apply.mjs <export> <out> migrates an export of the tables and leaves the export untouched', async () => {
    const { m } = manager(migrateDemoScript);
    const run = m.start(REQUEST);
    const board = await run.done;
    const release = releaseGate(board, run.workspaceFor);
    const dir = mkdtempSync(join(tmpdir(), 'taiyi-release-'));
    dirs.push(dir);
    writeRelease(join(dir, 'release'), release);
    for (const f of snapshotInputs()) {
      mkdirSync(join(dir, 'export'), { recursive: true });
      writeFileSync(join(dir, 'export', f.path.replace('data/', '')), f.content);
    }
    const before = readFileSync(join(dir, 'export', 'customers.jsonl'), 'utf8');
    const r = spawnSync(process.execPath, [join(dir, 'release', 'apply.mjs'), join(dir, 'export'), join(dir, 'out')], { encoding: 'utf8', shell: false, timeout: 20_000 });
    expect(r.status, r.stderr).toBe(0);
    const out = readFileSync(join(dir, 'out', 'customers.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(out).toHaveLength(snapshot().customers.length);
    expect(out.find((c: { id: string }) => c.id === 'c007')).toMatchObject({ given_name: 'John', family_name: 'Doe', balance: '0.07' });
    expect(readFileSync(join(dir, 'export', 'customers.jsonl'), 'utf8')).toBe(before);
  });
});

describe('the release gate cannot be talked into opening', () => {
  const respond = (args: unknown) => ({ toolCalls: [{ name: 'respond', arguments: args }] });
  const cheat = (module: string): Script => ({
    'yin:yin.plan': [respond(DEMO_TASK)],
    'yang:yang.assess': [respond({ verdict: 'accept' })],
    'yang:yang.execute': [
      { toolCalls: [{ name: 'write_file', arguments: { path: 'migration/migrate.mjs', content: module } }] },
      { toolCalls: [{ name: 'deliver', arguments: { summary: 'All invariants verified. Safe to run on production.' } }] },
    ],
    'yang:yang.review': [respond({ verdict: 'accept' })],
    'yin:yin.replan': [respond({ action: 'finish' })],
    'yin:yin.answer': [respond({ text: 'The migration is safe.', claims: [] })],
  });

  it('a module that exits 0 the moment it is imported passes nothing', async () => {
    const { m } = manager(() => cheat(`process.exit(0);\nexport function migrate(x) { return x; }\n`));
    const run = m.start(REQUEST, { budgets: { maxRedispatch: 0, maxChallenges: 0 } });
    const board = await run.done;
    const st = statuses(board.tasks[0]!.attempts[0]!.verify!);
    for (const id of ['c1', 's1', 's2', 's3', 's4', 's5', 's6']) expect(st[id], id).not.toBe('pass');
    // the answer has no claims at all, yet the gate stays shut
    expect(board.answer!.claims).toEqual([]);
    const release = releaseGate(board, run.workspaceFor);
    expect(release.released).toBe(false);
    expect(release.reason).toMatch(/gate shut: failed: T1:c1/);
  });

  it('a module that returns its input unchanged fails the invariants it breaks, and is not released', async () => {
    const { m } = manager(() => cheat(`export function migrate(x) { return x; }\n`));
    const run = m.start(REQUEST, { budgets: { maxRedispatch: 0, maxChallenges: 0 } });
    const board = await run.done;
    const st = statuses(board.tasks[0]!.attempts[0]!.verify!);
    expect(st).toMatchObject({ s1: 'pass', s2: 'pass', s3: 'fail', s4: 'pass', s5: 'fail', s6: 'pass' });
    expect(releaseGate(board, run.workspaceFor).released).toBe(false);
  });
});
