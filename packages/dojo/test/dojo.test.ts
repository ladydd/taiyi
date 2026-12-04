import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { EventDraft } from '@taiyi/protocol';
import { JsonlEventLog, LogLoadError, MemoryEventLog, loadRun, projectBoard } from '../src/index';

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'taiyi-dojo-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const fixedNow = () => '2026-01-01T00:00:00.000Z';

const criteria = [{ id: 'c1', description: 'exists', check: { kind: 'file_exists' as const, path: 'a.ts' } }];

function dispatch(taskId: string, attempt: number): EventDraft {
  return {
    kind: 's.task.dispatch',
    actor: 'yin',
    taskId,
    payload: {
      taskId,
      attempt,
      executor: 'yang',
      goal: `goal ${taskId}`,
      constraints: [],
      criteria,
      fixtures: [],
      advisories: [],
      tripwires: [],
      budget: { maxToolSteps: 5, timeoutMs: 1000 },
      lesson: attempt > 1 ? 'try harder' : null,
    },
  };
}

/** A small grammar of valid event drafts, enough to exercise every reducer branch. */
const draftArb: fc.Arbitrary<EventDraft[]> = fc
  .array(
    fc.oneof(
      fc.constant('toolResult' as const),
      fc.constant('delivery' as const),
      fc.constant('verify' as const),
      fc.constant('dissent' as const),
      fc.constant('redispatch' as const),
      fc.constant('newTask' as const),
      fc.constant('tripwire' as const),
    ),
    { maxLength: 25 },
  )
  .map((ops) => {
    const drafts: EventDraft[] = [
      { kind: 'run.started', actor: 'user', payload: { prompt: 'p', modeId: 'dispatch-execute', config: {} } },
      dispatch('T1', 1),
    ];
    let task = 1;
    const attempts: Record<string, number> = { T1: 1 };
    let round = 0;
    let n = 0;
    for (const op of ops) {
      const taskId = `T${task}`;
      const attempt = attempts[taskId]!;
      n++;
      switch (op) {
        case 'toolResult':
          drafts.push({ kind: 'yang.tool.result', actor: 'dojo', taskId, payload: { instanceId: 'i', callId: `c${n}`, tool: 'read_file', ok: true, output: 'SECRET-CONTENT' } });
          break;
        case 'delivery':
          drafts.push({ kind: 's.task.delivery', actor: 'yang', taskId, payload: { taskId, attempt, summary: 'done', artifacts: ['a.ts'], evidence: [], notes: { observation: null, inference: null, suggestion: null } } });
          break;
        case 'verify':
          drafts.push({ kind: 'gate.verify', actor: 'verifier', taskId, payload: { taskId, attempt, results: [{ criterionId: 'c1', status: 'pass', message: 'ok' }], passed: true, durationMs: 1 } });
          break;
        case 'dissent':
          round++;
          drafts.push({ kind: 's.dissent', actor: 'yang', taskId, payload: { taskId, attempt, round, kind: 'clarify', reason: 'why?' } });
          drafts.push({ kind: 's.ruling', actor: 'yin', taskId, payload: { taskId, attempt, round, text: 'because' } });
          break;
        case 'redispatch':
          attempts[taskId] = attempt + 1;
          drafts.push(dispatch(taskId, attempt + 1));
          break;
        case 'newTask':
          task++;
          attempts[`T${task}`] = 1;
          drafts.push(dispatch(`T${task}`, 1));
          break;
        case 'tripwire':
          drafts.push({ kind: 's.tripwire', actor: 'yang', taskId, payload: { taskId, attempt, tripwireId: 'w1', observation: 'hit' } });
          break;
      }
    }
    drafts.push({ kind: 'run.finished', actor: 'dojo', payload: {} });
    return drafts;
  });

describe('MemoryEventLog', () => {
  it('stamps contiguous seq numbers starting at 1', () => {
    const log = new MemoryEventLog('r1', { now: fixedNow });
    log.append({ kind: 'run.started', actor: 'user', payload: { prompt: 'p', modeId: 'm', config: {} } });
    log.append({ kind: 'run.finished', actor: 'dojo', payload: {} });
    expect(log.read().map((e) => e.seq)).toEqual([1, 2]);
    expect(log.lastSeq).toBe(2);
  });

  it('rejects invalid payloads and does not advance seq', () => {
    const log = new MemoryEventLog('r1');
    expect(() => log.append({ kind: 'run.failed', actor: 'dojo', payload: { reason: 42 as unknown as string } })).toThrow(/invalid payload/);
    expect(log.lastSeq).toBe(0);
  });

  it('P2: subscribe(from) replays then streams, with no gaps or duplicates', () => {
    fc.assert(
      fc.property(draftArb, fc.nat(), fc.nat(), (drafts, splitRaw, fromRaw) => {
        const log = new MemoryEventLog('r1', { now: fixedNow });
        const split = splitRaw % (drafts.length + 1);
        drafts.slice(0, split).forEach((d) => log.append(d));
        const from = 1 + (fromRaw % (drafts.length + 1));
        const seen: number[] = [];
        log.subscribe(from, (e) => seen.push(e.seq));
        drafts.slice(split).forEach((d) => log.append(d));
        const expected: number[] = [];
        for (let s = from; s <= drafts.length; s++) expected.push(s);
        expect(seen).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});

describe('JsonlEventLog + loadRun', () => {
  it('P1: replay from JSONL projects the same board as the live log', () => {
    fc.assert(
      fc.property(draftArb, (drafts) => {
        const dir = tempDir();
        const live = new JsonlEventLog(dir, 'r1', { now: fixedNow });
        drafts.forEach((d) => live.append(d));
        const loaded = loadRun(dir);
        expect(loaded.runId).toBe('r1');
        expect(loaded.events).toEqual(live.read());
        expect(projectBoard(loaded.events)).toEqual(projectBoard(live.read()));
      }),
      { numRuns: 40 },
    );
  });

  it('reports the line number of a corrupt line', () => {
    const dir = tempDir();
    const log = new JsonlEventLog(dir, 'r1', { now: fixedNow });
    log.append({ kind: 'run.started', actor: 'user', payload: { prompt: 'p', modeId: 'm', config: {} } });
    writeFileSync(join(dir, 'events.jsonl'), readFileSync(join(dir, 'events.jsonl'), 'utf8') + '{oops\n');
    expect(() => loadRun(dir)).toThrow(LogLoadError);
    try {
      loadRun(dir);
    } catch (e) {
      expect((e as LogLoadError).line).toBe(2);
    }
  });

  it('rejects a gap in seq numbers', () => {
    const dir = tempDir();
    const log = new JsonlEventLog(dir, 'r1', { now: fixedNow });
    log.append({ kind: 'run.started', actor: 'user', payload: { prompt: 'p', modeId: 'm', config: {} } });
    log.append({ kind: 'run.finished', actor: 'dojo', payload: {} });
    const [first, second] = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n');
    const bumped = JSON.stringify({ ...JSON.parse(second!), seq: 3 });
    writeFileSync(join(dir, 'events.jsonl'), `${first}\n${bumped}\n`);
    expect(() => loadRun(dir)).toThrow(/expected seq 2, found 3/);
  });
});

describe('projectBoard', () => {
  it('never copies tool output into the board, only seq pointers', () => {
    fc.assert(
      fc.property(draftArb, (drafts) => {
        const log = new MemoryEventLog('r1', { now: fixedNow });
        drafts.forEach((d) => log.append(d));
        const board = projectBoard(log.read());
        expect(JSON.stringify(board)).not.toContain('SECRET-CONTENT');
        const toolSeqs = log.read().filter((e) => e.kind === 'yang.tool.result').map((e) => e.seq);
        const onBoard = board.tasks.flatMap((t) => t.attempts.flatMap((a) => a.evidence));
        expect(onBoard.sort((a, b) => a - b)).toEqual(toolSeqs);
      }),
      { numRuns: 100 },
    );
  });

  it('tracks attempts, redispatch counts and terminal status', () => {
    const log = new MemoryEventLog('r1', { now: fixedNow });
    const drafts: EventDraft[] = [
      { kind: 'run.started', actor: 'user', payload: { prompt: 'p', modeId: 'm', config: {} } },
      dispatch('T1', 1),
      dispatch('T1', 2),
      { kind: 'run.finished', actor: 'dojo', payload: {} },
    ];
    drafts.forEach((d) => log.append(d));
    const b = projectBoard(log.read());
    expect(b.tasks[0]!.attempts.map((a) => a.attempt)).toEqual([1, 2]);
    expect(b.used.redispatch.T1).toBe(1);
    expect(b.status).toBe('finished');
  });
});
