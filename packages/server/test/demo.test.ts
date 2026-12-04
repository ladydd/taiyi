import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isSLine, type TaiyiEvent } from '@taiyi/protocol';
import { scripted, type Script, type ScriptedModel } from '@taiyi/seats';
import { RunManager, demoScript, dualDemoScript, parseConfig, DEMO_PROMPT } from '../src/index';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function manager(script: Script, mode: 'dispatch-execute' | 'dual-execute') {
  const dataDir = mkdtempSync(join(tmpdir(), 'taiyi-demo-'));
  dirs.push(dataDir);
  const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } }, mode: { id: mode }, dataDir });
  const models: { yin?: ScriptedModel; yang?: ScriptedModel } = {};
  const m = new RunManager(cfg, () => {
    models.yin = scripted(script, 'yin');
    models.yang = scripted(script, 'yang');
    return { yin: models.yin, yang: models.yang };
  });
  return { m, models };
}

const flow = (events: readonly TaiyiEvent[]) =>
  events.filter((e) => isSLine(e.kind) || e.kind.startsWith('gate.') || e.kind === 'yin.decision' || e.kind.startsWith('run.')).map((e) => e.kind);

describe('E2E-6 exam challenge (the mode-1 demo)', () => {
  it('a wrong expectation is challenged, corrected by yin, re-verified, and the answer says so', async () => {
    const { m, models } = manager(demoScript(), 'dispatch-execute');
    const { done, log } = m.start(DEMO_PROMPT);
    const board = await done;
    expect(board.status).toBe('finished');

    expect(flow(log.read())).toEqual([
      'run.started',
      's.task.dispatch',
      'gate.assess',
      's.dissent',
      's.ruling',
      's.task.delivery',
      'gate.verify', //   ❌ the code is wrong
      'gate.review', //   yang accepts the failure
      'yin.decision', //  redispatch with a lesson
      's.task.dispatch',
      'gate.assess',
      's.task.delivery',
      'gate.verify', //   ❌ only case 4, which contradicts the ruling
      'gate.review',
      's.challenge', //   yang challenges case 4
      's.amend', //       yin upholds and corrects it
      'gate.verify', //   ✅ same attempt, corrected exam, no re-execution
      'yin.decision', //  finish
      'run.answer',
      'run.finished',
    ]);

    const t1 = board.tasks[0]!;
    expect(t1.amended).toEqual(['c2']);
    const a2 = t1.attempts[1]!;
    expect(a2.verifyHistory.map((v) => v.passed)).toEqual([false, true]);
    expect(a2.challenges[0]).toMatchObject({ criterionId: 'c2', upheld: true });
    const c2 = t1.criteria.find((c) => c.id === 'c2')!;
    expect(c2.check.kind === 'function_cases' && c2.check.cases[3]!.expected).toBe('crème-brûlée');

    expect(board.answer!.claims.map((c) => [c.status, c.strength, c.amended])).toEqual([
      ['verified', 'behavioral', true],
      ['unverified', 'none', false],
    ]);

    // the reviewer saw the verify report, not yang's earlier tool output
    const review = models.yang!.requests.find((r) => r.tag === 'yang:yang.review')!;
    expect(review.tools?.map((t) => t.name)).toEqual(['respond']);
    expect(JSON.stringify(review.messages)).not.toContain('export function slugify');
  });

  it('a rejected challenge goes back to yin to replan, and the exam stays as it was', async () => {
    const s = demoScript();
    s['yin:yin.adjudicate'] = [{ toolCalls: [{ name: 'respond', arguments: { upheld: false, reason: '去掉重音是对的' } }] }];
    s['yin:yin.replan'] = [s['yin:yin.replan']![0]!, { toolCalls: [{ name: 'respond', arguments: { action: 'abandon', reason: '实现与考卷不一致' } }] }];
    const { m } = manager(s, 'dispatch-execute');
    const board = await m.start(DEMO_PROMPT).done;
    expect(board.tasks[0]!.amended).toEqual([]);
    expect(board.tasks[0]!.attempts[1]!.challenges[0]).toMatchObject({ upheld: false });
    expect(board.answer!.claims[0]!.status).toBe('failed');
  });
});

describe('E2E-7 dual-execute (the dual demo)', () => {
  it('both seats solve the same exam in separate workspaces and the hand picks the winner', async () => {
    const { m, models } = manager(dualDemoScript(), 'dual-execute');
    const { done, log } = m.start(DEMO_PROMPT);
    const board = await done;
    expect(board.status).toBe('finished');
    expect(flow(log.read())).toEqual([
      'run.started',
      's.task.dispatch', // T1-yang
      'gate.assess',
      's.task.delivery',
      'gate.verify',
      's.task.dispatch', // T1-yin, same exam
      'gate.assess',
      's.task.delivery',
      'gate.verify',
      'gate.compare',
      'run.answer',
      'run.finished',
    ]);
    const [yang, yin] = board.tasks;
    expect(yang!.executor).toBe('yang');
    expect(yin!.executor).toBe('yin');
    expect(yin!.criteria).toEqual(yang!.criteria);
    expect(board.comparison).toMatchObject({ winner: 'T1-yin' });
    // claims resolve to the winner's verification
    expect(board.answer!.claims[0]).toMatchObject({ status: 'verified', strength: 'behavioral' });
    // the yin seat really executed (with tools) in its own instance
    const yinExec = models.yin!.requests.filter((r) => r.tag === 'yin:yin.execute');
    expect(yinExec.length).toBeGreaterThan(0);
    expect(yinExec[0]!.tools?.map((t) => t.name)).toContain('write_file');
    expect(JSON.stringify(yinExec[0]!.messages)).not.toContain('Battle board');
  });
});
