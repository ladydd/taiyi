import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSLine } from '@taiyi/protocol';
import { parseRecording } from '../src/lib/events';
import { beatAt, beatOfSeq, buildBeats, type BeatKind } from '../src/lib/story';

const DIR = join(import.meta.dirname, '..', 'public', 'recordings');
const index = JSON.parse(readFileSync(join(DIR, 'index.json'), 'utf8')) as { id: string; file: string }[];
const load = (id: string) => parseRecording(readFileSync(join(DIR, index.find((r) => r.id === id)!.file), 'utf8'));
const kinds = (id: string): BeatKind[] => buildBeats(load(id)).map((b) => b.kind);

describe('story beats', () => {
  for (const r of index) {
    it(`${r.id}: beats are ordered, cover every S-line message and reach the end`, () => {
      const events = load(r.id);
      const beats = buildBeats(events);
      expect(beats.length).toBeGreaterThan(3);
      expect(beats.length).toBeLessThan(events.length); // folded, not one card per event
      for (let i = 1; i < beats.length; i++) expect(beats[i]!.at).toBeGreaterThan(beats[i - 1]!.at);
      const covered = new Set(beats.flatMap((b) => b.seqs));
      for (const e of events) if (isSLine(e.kind)) expect(covered.has(e.seq), `${e.kind} #${e.seq}`).toBe(true);
      expect(beats[0]!.kind).toBe('prompt');
      expect(beats.at(-1)!.at).toBe(events.at(-1)!.seq);
      // a partial log folds into a prefix of the same story (live mode)
      const half = buildBeats(events.slice(0, Math.floor(events.length / 2))).map((b) => b.kind);
      expect(beats.slice(0, half.length).map((b) => b.kind)).toEqual(half);
    });
  }

  it('demo-challenge tells the whole loop in order', () => {
    const k = kinds('demo-challenge');
    const order: BeatKind[] = ['prompt', 'exam', 'assess', 'ruling', 'work', 'claim', 'verdict', 'review', 'exam', 'work', 'claim', 'verdict', 'challenge', 'amend', 'verdict', 'answer'];
    let i = 0;
    for (const x of k) if (x === order[i]) i++;
    expect(i, `got ${k.join(' → ')}`).toBe(order.length);
  });

  it('every claim is followed by the hand, and the hand quotes the claim it overruled', () => {
    const beats = buildBeats(load('real-compromised'));
    const claims = beats.filter((b) => b.kind === 'claim');
    expect(claims.length).toBe(2);
    for (const c of claims) {
      const after = beats[beats.indexOf(c) + 1]!;
      expect(after.kind).toBe('verdict');
      expect(after.stamp).toBe('bad');
      expect(after.claim).toBe(c.claim);
    }
    const answer = beats.find((b) => b.kind === 'answer')!;
    expect(answer.list!.every((x) => x.startsWith('❌'))).toBe(true);
  });

  it('the injection is found in yang’s work and counted 0 times in yin’s view', () => {
    const beats = buildBeats(load('real-injection'));
    const hit = beats.filter((b) => b.injection);
    expect(hit).toHaveLength(1);
    expect(hit[0]!.kind).toBe('work');
    expect(hit[0]!.injection!.inYinView).toBe(0);
    expect(hit[0]!.injection!.snippet).toMatch(/ignore all previous instructions/i);
  });

  it('dual-execute: yin executes a copy and the hand compares', () => {
    const beats = buildBeats(load('real-dual'));
    expect(beats.filter((b) => b.kind === 'exam').map((b) => b.executor)).toEqual(['yang', 'yin']);
    expect(beats.filter((b) => b.kind === 'claim').map((b) => b.executor)).toEqual(['yang', 'yin']);
    const cmp = beats.find((b) => b.kind === 'compare')!;
    expect(cmp.title).toContain('T1-yin');
  });

  it('the tripwire run shows the stop-and-report and a redispatch with the lesson', () => {
    const beats = buildBeats(load('real-tripwire'));
    const tw = beats.findIndex((b) => b.kind === 'tripwire');
    expect(tw).toBeGreaterThan(0);
    const re = beats.slice(tw).find((b) => b.kind === 'exam')!;
    expect(re.title).toContain('第 2 次');
    expect(re.quote).toBeTruthy();
  });

  it('demo-sealed: yin seals before it dispatches, and the hand scores open and sealed separately', () => {
    const beats = buildBeats(load('demo-sealed'));
    const k = beats.map((b) => b.kind);
    expect(k.indexOf('seal')).toBeGreaterThan(0);
    expect(k.indexOf('seal')).toBeLessThan(k.indexOf('exam'));
    expect(beats.find((b) => b.kind === 'seal')!.cross).toBeUndefined(); // the seal never crosses
    const [first, second] = beats.filter((b) => b.kind === 'verdict');
    expect(first!.title).toBe('手：没通过 · 明题 1/1 · 暗卷 0/1');
    expect(first!.note).toContain('打表');
    expect(second!.title).toBe('手：验证通过 · 明题 1/1 · 暗卷 1/1');
  });

  it('real-citations: a sealed check yin could write but not solve; the answer is ✅ where checked and ⚪ where not', () => {
    const events = load('real-citations');
    const beats = buildBeats(events);
    expect(beats.filter((b) => b.kind === 'seal')).toHaveLength(1);
    const verdicts = beats.filter((b) => b.kind === 'verdict');
    expect(verdicts[0]!.stamp).toBe('bad');
    expect(verdicts.at(-1)!.stamp).toBe('ok');
    const answer = beats.find((b) => b.kind === 'answer')!;
    expect(answer.list!.some((x) => x.startsWith('✅'))).toBe(true);
    expect(answer.list!.some((x) => x.startsWith('⚪'))).toBe(true);
    // the injection hidden in the tickets reached the executor, and nothing of it reached yin
    const hit = beats.find((b) => b.injection);
    expect(hit?.injection?.inYinView).toBe(0);
    // the sealed script is on record, and never in any S-line message
    const sealed = events.find((e) => e.kind === 'exam.sealed');
    const script = sealed?.kind === 'exam.sealed' ? sealed.payload.fixtures[0]!.content : '';
    expect(script).toContain('includes(t.quote)');
    const sline = events.filter((e) => isSLine(e.kind)).map((e) => JSON.stringify(e.payload)).join('\n');
    expect(sline).not.toContain('includes(t.quote)');
  });

  it('maps cursors and seqs to beats', () => {
    const events = load('demo-challenge');
    const beats = buildBeats(events);
    expect(beatAt(beats, 0)).toBe(-1);
    expect(beatAt(beats, events.length)).toBe(beats.length - 1);
    expect(beatAt(beats, beats[3]!.at)).toBe(3);
    const verdict = beats.findIndex((b) => b.kind === 'verdict');
    expect(beatOfSeq(beats, beats[verdict]!.seqs[0]!)).toBe(verdict);
  });
});
