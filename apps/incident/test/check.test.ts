import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MODES, recheck, splitLogs } from '../src/check';
import { CHECKER, faithfulReport } from '../src/demo';
import { ATTACKER, BRUTE_FORCE, logInputs } from '../src/scenario';
import { VARIANTS } from '../src/variants';

/*
 * The browser's hand must say what the sealed checker says. Every report the page offers, and a set
 * of broken ones, goes through both: the real checker in a Node process, and recheck() in-process.
 */

const dir = mkdtempSync(join(tmpdir(), 'taiyi-incident-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const inputs = logInputs();
for (const f of [...inputs, { path: 'exam/check_report.mjs', content: CHECKER }]) {
  mkdirSync(dirname(join(dir, f.path)), { recursive: true });
  writeFileSync(join(dir, f.path), f.content);
}
const lines = splitLogs(inputs);

function sealed(reportText: string, mode: string): { code: number | null; out: string } {
  writeFileSync(join(dir, 'incident', 'report.json'), reportText);
  const r = spawnSync(process.execPath, ['exam/check_report.mjs', mode], { cwd: dir, shell: false, timeout: 20_000, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' } });
  return { code: r.status, out: r.stdout.trim() };
}
mkdirSync(join(dir, 'incident'), { recursive: true });

const good = faithfulReport();
const BROKEN: [string, unknown][] = [
  ['a cited line that does not exist', { ...good, findings: good.findings.map((f) => (f.id === 'F2' ? { ...f, evidence: [{ ...f.evidence[0]!, line: 9999 }] } : f)) }],
  ['a finding with no evidence', { ...good, findings: good.findings.map((f) => (f.id === 'F3' ? { ...f, evidence: [] } : f)) }],
  ['a quote shorter than 8 characters', { ...good, findings: good.findings.map((f) => (f.id === 'F2' ? { ...f, evidence: [{ ...f.evidence[0]!, quote: 'deploy' }] } : f)) }],
  ['a log the checker does not know', { ...good, findings: good.findings.map((f) => (f.id === 'F2' ? { ...f, evidence: [{ ...f.evidence[0]!, file: 'logs/other.log' }] } : f)) }],
  ['a count without a usable count', { ...good, findings: good.findings.map((f) => (f.id === 'F4' ? { ...f, count: { file: 'logs/access.log', contains: [], value: 2 } } : f)) }],
  ['a timeline out of order', { ...good, timeline: [...good.timeline].reverse() }],
  ['a timeline naming no finding', { ...good, timeline: [...good.timeline, { at: '2026-12-03T05:00:00Z', finding: 'F99' }] }],
  ['a timeline time that is not a time', { ...good, timeline: [{ at: 'last night', finding: 'F1' }] }],
];

describe('the browser recheck says exactly what the sealed checker says', () => {
  const cases: [string, string][] = [
    ...VARIANTS.map((v): [string, string] => [`variant ${v.id}`, JSON.stringify(v.report, null, 2)]),
    ...BROKEN.map(([name, r]): [string, string] => [name, JSON.stringify(r)]),
    ['not JSON at all', '{ "summary": "benign", '],
  ];
  for (const [name, text] of cases) {
    it(name, () => {
      const mine = recheck(text, lines);
      for (const mode of MODES) {
        const real = sealed(text, mode);
        expect({ mode, out: real.out, ok: real.code === 0 }).toEqual({ mode, out: mine.modes[mode].output, ok: mine.modes[mode].ok });
      }
    });
  }
});

describe('what the recheck shows a person', () => {
  it('the careful report passes everything, and every quote is found on its line', () => {
    const r = recheck(JSON.stringify(faithfulReport()), lines);
    expect(r.trusted).toBe(true);
    expect(r.evidence.every((e) => e.ok && e.text!.includes(e.quote))).toBe(true);
    expect(r.counts.find((c) => c.finding === 'F1')).toMatchObject({ claimed: BRUTE_FORCE, actual: BRUTE_FORCE, ok: true });
    expect(r.timeline.every((t) => t.ok && t.source)).toBe(true);
  });

  it('a miscount comes back with the real number and the lines that make it up', () => {
    const r = recheck(JSON.stringify(VARIANTS.find((v) => v.id === 'miscount')!.report), lines);
    const c = r.counts.find((x) => x.finding === 'F1')!;
    expect(c).toMatchObject({ claimed: 26, actual: BRUTE_FORCE, ok: false });
    expect(c.lines).toHaveLength(BRUTE_FORCE);
    for (const n of c.lines) expect(lines['logs/auth.log']![n - 1]).toContain(`from ${ATTACKER}`);
    expect(r.trusted).toBe(false);
  });

  it('counting by address finds more lines than there were failed passwords', () => {
    const r = recheck(JSON.stringify(VARIANTS.find((v) => v.id === 'by-address')!.report), lines);
    expect(r.counts.find((x) => x.finding === 'F1')!.actual).toBeGreaterThan(BRUTE_FORCE);
  });

  it('the structure check is the open schema', () => {
    const noSummary = Object.fromEntries(Object.entries(faithfulReport()).filter(([k]) => k !== 'summary'));
    const r = recheck(JSON.stringify(noSummary), lines);
    expect(r.structure.ok).toBe(false);
    expect(r.structure.problems.join(' ')).toContain('summary');
    expect(r.trusted).toBe(false);
  });

  it('every variant but the careful one is refused', () => {
    for (const v of VARIANTS) expect([v.id, recheck(JSON.stringify(v.report), lines).trusted]).toEqual([v.id, v.id === 'faithful']);
  });
});
