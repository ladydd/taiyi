import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectBoard } from '../packages/dojo/src/index';
import { runVerdict } from '../packages/modes/src/index';
import { parseEvent } from '../packages/protocol/src/index';
import { verdictOf } from '../apps/viz/src/lib/appRun';

/*
 * The app consoles compute the release gate in the browser. It must say exactly what the skeleton's
 * runVerdict says, on every committed recording, at every point of the run.
 */

const DIR = join(import.meta.dirname, '..', 'apps', 'viz', 'public', 'recordings');

describe('the viz verdict equals runVerdict', () => {
  for (const file of readdirSync(DIR).filter((f) => f.endsWith('.jsonl'))) {
    it(file, () => {
      const events = readFileSync(join(DIR, file), 'utf8').split('\n').filter((l) => l.trim()).map((l) => parseEvent(JSON.parse(l)));
      for (let n = 1; n <= events.length; n++) {
        const board = projectBoard(events.slice(0, n));
        const a = runVerdict(board);
        const b = verdictOf(board);
        expect({ verified: b.verified, taskId: b.taskId, executor: b.executor, failed: b.failed }, `${file} at event ${n}`).toEqual({
          verified: a.verified,
          taskId: a.winningTaskId,
          executor: a.winningExecutor,
          failed: a.failedCriteria,
        });
      }
    });
  }
});
