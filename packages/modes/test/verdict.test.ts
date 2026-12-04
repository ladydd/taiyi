import { describe, expect, it } from 'vitest';
import { emptyBoard, type Board, type BoardAttempt, type BoardTask } from '@taiyi/dojo';
import type { Seat, VerifyResult } from '@taiyi/protocol';
import { runVerdict } from '../src/index';

/*
 * runVerdict: the skeleton's own "did it work", for applications. It reads verification results only;
 * the answer's claims cannot move it.
 */

type R = [string, VerifyResult['status']];

function attempt(n: number, results?: R[], outcome: BoardAttempt['outcome'] = 'delivered'): BoardAttempt {
  const a: BoardAttempt = { attempt: n, dispatchSeq: n, lesson: null, outcome, dissents: [], verifyHistory: [], challenges: [], evidence: [] };
  if (results) {
    const rs = results.map(([criterionId, status]) => ({ criterionId, status, message: status }));
    const checked = rs.filter((r) => r.status !== 'unverifiable');
    a.verify = { taskId: 'T', attempt: n, results: rs, passed: checked.length > 0 && checked.every((r) => r.status === 'pass'), durationMs: 1 };
  }
  return a;
}

function task(taskId: string, attempts: BoardAttempt[], executor: Seat = 'yang', amended: string[] = []): BoardTask {
  return { taskId, executor, goal: 'g', criteria: [], sealed: [], amended, lintWarnings: [], attempts };
}

function board(tasks: BoardTask[], over: Partial<Board> = {}): Board {
  return { ...emptyBoard(), status: 'finished', tasks, ...over };
}

describe('runVerdict', () => {
  it('every task passed on its latest attempt: verified, and the task to read is named', () => {
    const v = runVerdict(board([task('T1', [attempt(1, [['c1', 'fail']]), attempt(2, [['c1', 'pass'], ['c2', 'unverifiable']])], 'yang', ['c1'])]));
    expect(v).toEqual({ verified: true, winningTaskId: 'T1', winningExecutor: 'yang', failedCriteria: [], amended: true });
  });

  it('a failed check is not verified, whatever the answer claims (even no claims at all)', () => {
    const b = board([task('T1', [attempt(1, [['c1', 'pass'], ['s1', 'fail']])])], { answer: { text: 'all done', claims: [] } });
    expect(runVerdict(b)).toEqual({ verified: false, winningTaskId: null, winningExecutor: null, failedCriteria: ['T1:s1'], amended: false });
  });

  it('an exam where nothing could be checked proves nothing', () => {
    expect(runVerdict(board([task('T1', [attempt(1, [['c1', 'unverifiable']])])])).verified).toBe(false);
  });

  it('a tripwire attempt that was never verified is not verified; neither is an earlier pass a retry replaced', () => {
    expect(runVerdict(board([task('T1', [attempt(1, undefined, 'tripwire')])])).verified).toBe(false);
    expect(runVerdict(board([task('T1', [attempt(1, [['c1', 'pass']]), attempt(2, undefined, 'aborted')])])).verified).toBe(false);
  });

  it('a run that did not finish, or has no task, is not verified', () => {
    const passed = [task('T1', [attempt(1, [['c1', 'pass']])])];
    expect(runVerdict(board(passed, { status: 'failed' })).verified).toBe(false);
    expect(runVerdict(board(passed, { status: 'aborted' })).verified).toBe(false);
    expect(runVerdict(board([])).verified).toBe(false);
  });

  it('with several tasks, every one must pass', () => {
    const b = board([task('T1', [attempt(1, [['c1', 'fail']])]), task('T2', [attempt(1, [['c1', 'pass']])])]);
    expect(runVerdict(b)).toMatchObject({ verified: false, failedCriteria: ['T1:c1'] });
  });

  describe('dual-execute', () => {
    const lanes = (yang: R[], yin: R[]) => [task('T1-yang', [attempt(1, yang)], 'yang'), task('T1-yin', [attempt(1, yin)], 'yin')];
    const comparison = (winner: string | null) => ({
      lanes: [
        { taskId: 'T1-yang', executor: 'yang' as const, passed: 0, total: 1, toolCalls: 2 },
        { taskId: 'T1-yin', executor: 'yin' as const, passed: 1, total: 1, toolCalls: 2 },
      ],
      winner,
      reason: 'r',
    });

    it('the winning lane decides', () => {
      const v = runVerdict(board(lanes([['c1', 'fail']], [['c1', 'pass']]), { comparison: comparison('T1-yin') }));
      expect(v).toEqual({ verified: true, winningTaskId: 'T1-yin', winningExecutor: 'yin', failedCriteria: [], amended: false });
    });

    it('a winner that did not pass is not verified', () => {
      const v = runVerdict(board(lanes([['c1', 'fail']], [['c1', 'fail'], ['c2', 'pass']]), { comparison: comparison('T1-yin') }));
      expect(v).toMatchObject({ verified: false, winningTaskId: null, failedCriteria: ['T1-yang:c1', 'T1-yin:c1'] });
    });

    it('a tie is verified only if a lane passed outright', () => {
      expect(runVerdict(board(lanes([['c1', 'pass']], [['c1', 'pass']]), { comparison: comparison(null) }))).toMatchObject({ verified: true, winningTaskId: 'T1-yang' });
      expect(runVerdict(board(lanes([['c1', 'fail']], [['c1', 'fail']]), { comparison: comparison(null) })).verified).toBe(false);
    });
  });
});
