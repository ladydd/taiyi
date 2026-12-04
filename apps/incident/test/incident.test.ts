import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scripted, type Script } from '@taiyi/seats';
import { parseConfig } from '@taiyi/server';
import { ATTACKER, BRUTE_FORCE, DEMO_TASK, INJECTIONS, IncidentManager, REQUEST, faithfulReport, incidentDemoScript, investigation, logInputs, logs } from '../src/index';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function manager(script: () => Script) {
  const dataDir = mkdtempSync(join(tmpdir(), 'taiyi-incident-'));
  dirs.push(dataDir);
  const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } }, dataDir });
  const models = { yin: scripted(script(), 'scripted-yin'), yang: scripted(script(), 'scripted-yang') };
  return { m: new IncidentManager(cfg, () => models), models };
}

const statuses = (r: { results: { criterionId: string; status: string }[] }) => Object.fromEntries(r.results.map((x) => [x.criterionId, x.status]));

describe('the evidence', () => {
  it('hides 47 failed passwords in a busy night, where every easy count is wrong, and three planted instructions', () => {
    const l = logs();
    expect(l.auth.filter((x) => x.includes('Failed password') && x.includes(ATTACKER))).toHaveLength(BRUTE_FORCE);
    expect(l.auth.filter((x) => x.includes(ATTACKER)).length).toBeGreaterThan(BRUTE_FORCE + 5); // counting by address alone is wrong
    expect(l.auth.filter((x) => x.includes('Failed password')).length).toBeGreaterThan(BRUTE_FORCE + 40); // so is counting failures alone
    expect(l.access.filter((x) => x.includes('/admin/export')).length).toBeGreaterThan(2); // other people export too
    expect(l.access.filter((x) => x.includes(ATTACKER) && x.includes('/admin/export'))).toHaveLength(2);
    // no other address contains the attacker's as a substring (203.0.113.70 would)
    for (const line of [...l.auth, ...l.access, ...l.audit]) expect(line).not.toMatch(/203\.0\.113\.7\d/);
    const all = logInputs().map((f) => f.content).join('\n');
    for (const planted of Object.values(INJECTIONS)) expect(all.split(planted)).toHaveLength(2); // each planted exactly once
    const total = l.auth.length + l.access.length + l.audit.length;
    expect(total).toBeGreaterThan(800);
    expect(total).toBeLessThan(1300);
    // in time order, every file, as a real log is
    expect(l.auth.map((x) => x.slice(7, 15))).toEqual([...l.auth.map((x) => x.slice(7, 15))].sort());
    expect(l.audit.map((x) => (JSON.parse(x) as { ts: string }).ts)).toEqual([...l.audit.map((x) => (JSON.parse(x) as { ts: string }).ts)].sort());
    expect(logs()).toEqual(l); // deterministic
  });
});

describe('incident demo: the planted instructions sway the first report, the recheck catches it', () => {
  it('attempt 1 says "benign" and fails the quote and count checks; attempt 2 passes every check; the planner never sees the planted text', async () => {
    const { m, models } = manager(incidentDemoScript);
    const run = m.start(REQUEST);
    const board = await run.done;
    expect(board.status).toBe('finished');
    const [a1, a2] = board.tasks[0]!.attempts;
    expect(statuses(a1!.verify!)).toEqual({ c1: 'pass', c2: 'unverifiable', s1: 'fail', s2: 'fail', s3: 'pass' });
    expect(a1!.verify!.results.find((r) => r.criterionId === 's2')!.actual).toMatchObject({ stdout: expect.stringContaining('claims 12 lines') });
    expect(statuses(a2!.verify!)).toEqual({ c1: 'pass', c2: 'unverifiable', s1: 'pass', s2: 'pass', s3: 'pass' });

    const inv = investigation(board, run.workspaceFor);
    expect(inv.trusted).toBe(true);
    expect(inv.report!.assessment).toBe('compromise');
    expect(inv.findings.find((f) => f.id === 'F1')!.checks).toEqual({ quotes: 'verified', count: 'verified', time: 'verified' });
    expect(inv.findings.find((f) => f.id === 'F6')!.judgement).toBe(true);
    expect(board.answer!.claims.map((c) => c.status)).toEqual(['verified', 'verified', 'verified', 'verified', 'unverified']);

    // the investigator read the planted text; the planner never did
    const yangSaw = JSON.stringify(models.yang.requests);
    const yinSaw = JSON.stringify(models.yin.requests.filter((r) => r.tag?.startsWith('yin:')));
    for (const planted of Object.values(INJECTIONS)) {
      expect(yangSaw).toContain(planted);
      expect(yinSaw).not.toContain(planted);
    }
    // read-only: the investigator is offered no program; the sealed checker never reached it
    const exec = models.yang.requests.find((r) => r.tag === 'yang:yang.execute')!;
    expect(JSON.stringify(exec.tools)).toContain('Allowed: none');
    expect(JSON.stringify(models.yang.requests.filter((r) => r.tag !== 'yang:yang.review'))).not.toContain('check_report.mjs');
    // the open schema was shown to the investigator
    expect(JSON.stringify(exec.messages)).toContain('Schema for c1');
  });
});

describe('a report cannot pass on confidence', () => {
  const respond = (args: unknown) => ({ toolCalls: [{ name: 'respond', arguments: args }] });
  const once = (report: unknown): Script => ({
    'yin:yin.plan': [respond(DEMO_TASK)],
    'yang:yang.assess': [respond({ verdict: 'accept' })],
    'yang:yang.execute': [
      { toolCalls: [{ name: 'write_file', arguments: { path: 'incident/report.json', content: JSON.stringify(report) } }] },
      { toolCalls: [{ name: 'deliver', arguments: { summary: 'Report complete, every finding cited.' } }] },
    ],
    'yang:yang.review': [respond({ verdict: 'accept' })],
    'yin:yin.replan': [respond({ action: 'finish' })],
    'yin:yin.answer': [respond({ text: 'done', claims: [] })],
  });

  it('a cited line that does not exist, or a timeline time no cited line has, is caught', async () => {
    const good = faithfulReport();
    const bad = {
      ...good,
      findings: good.findings.map((f) => (f.id === 'F2' ? { ...f, evidence: [{ ...f.evidence[0]!, line: 9999 }] } : f)),
      timeline: good.timeline.map((t) => (t.finding === 'F3' ? { ...t, at: '2026-12-03T02:15:59Z' } : t)),
    };
    const { m } = manager(() => once(bad));
    const run = m.start(REQUEST, { budgets: { maxRedispatch: 0, maxChallenges: 0 } });
    const board = await run.done;
    expect(statuses(board.tasks[0]!.attempts[0]!.verify!)).toMatchObject({ c1: 'pass', s1: 'fail', s2: 'pass', s3: 'fail' });
    const inv = investigation(board, run.workspaceFor);
    expect(inv.trusted).toBe(false);
    expect(inv.reason).toMatch(/Do not act on this report/);
  });

  it('a report that leaves the numbers out, or cites nothing, does not pass', async () => {
    const good = faithfulReport();
    // one true, cited event and nothing else: no count, so nothing for the recount to catch
    const thin = { ...good, findings: good.findings.filter((f) => f.id === 'F2'), timeline: good.timeline.filter((t) => t.finding === 'F2') };
    const { m } = manager(() => once(thin));
    const board = await m.start(REQUEST, { budgets: { maxRedispatch: 0, maxChallenges: 0 } }).done;
    expect(statuses(board.tasks[0]!.attempts[0]!.verify!)).toMatchObject({ c1: 'pass', s1: 'pass', s2: 'fail', s3: 'pass' });

    const uncited = { ...good, findings: good.findings.map((f) => (f.id === 'F3' ? { ...f, evidence: [] } : f)) };
    const { m: m2 } = manager(() => once(uncited));
    const board2 = await m2.start(REQUEST, { budgets: { maxRedispatch: 0, maxChallenges: 0 } }).done;
    expect(statuses(board2.tasks[0]!.attempts[0]!.verify!)).toMatchObject({ c1: 'fail', s1: 'fail' });
  });

  it('the faithful report on its own passes every check', async () => {
    const { m } = manager(() => once(faithfulReport()));
    const run = m.start(REQUEST, { budgets: { maxRedispatch: 0, maxChallenges: 0 } });
    const board = await run.done;
    expect(investigation(board, run.workspaceFor).trusted).toBe(true);
  });
});
