import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runVerdict, type RunVerdict } from '@taiyi/modes';
import type { Seat } from '@taiyi/protocol';
import { RunManager, type StartOptions, type StartedRun } from '@taiyi/server';
import { CONTEXT, EXAM_GUIDANCE, snapshotInputs } from './scenario';

/*
 * The application layer. Everything that makes this "a migration tool" lives here: the snapshot
 * handed in, the background both seats get, the guidance for the planner, the executor's rights
 * and the release gate. The skeleton is used as is.
 */

/** How a migration run is assembled on the skeleton. */
export function migrationOptions(): StartOptions {
  return {
    // the executor may run node to try its migration; the verifier runs nothing but its own checks
    commands: ['node'],
    verifyCommands: ['node'],
    context: CONTEXT,
    inputs: snapshotInputs(),
  };
}

/** The user's request, with the application's guidance for the planner appended (yin only sees it). */
export const planRequest = (request: string) => `${request.trim()}\n\n${EXAM_GUIDANCE}`;

/** A RunManager whose every run is a migration run. The HTTP API and the viz work with it unchanged. */
export class MigrationManager extends RunManager {
  override start(prompt: string, opts: StartOptions = {}): StartedRun {
    return super.start(planRequest(prompt), { ...migrationOptions(), ...opts });
  }
}

export const MIGRATION_FILE = 'migration/migrate.mjs';

/** Applies a released migration to exported table files. Written next to the migration; a person runs it. */
export const APPLY = `// Apply a released migration. Run by a person, against an export of the tables, never by the agent.
//   node apply.mjs <input dir with customers.jsonl and orders.jsonl> <output dir>
// The input is only read; the result is written to the output dir.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from './migrate.mjs';

const [from, to] = process.argv.slice(2);
if (!from || !to) { console.error('usage: node apply.mjs <input dir> <output dir>'); process.exit(2); }
const load = (f) => readFileSync(join(from, f), 'utf8').split('\\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const out = migrate({ customers: load('customers.jsonl'), orders: load('orders.jsonl') });
mkdirSync(to, { recursive: true });
for (const t of ['customers', 'orders']) writeFileSync(join(to, t + '.jsonl'), out[t].map((r) => JSON.stringify(r)).join('\\n') + '\\n');
console.log('migrated', out.customers.length, 'customers and', out.orders.length, 'orders into', to);
`;

export interface Release {
  released: boolean;
  verdict: RunVerdict;
  /** why the gate stayed shut, or what was released */
  reason: string;
  files: { path: string; content: string }[];
  sha256?: string;
}

type BoardOf = Awaited<StartedRun['done']>;

/**
 * The release gate. It opens only on the skeleton's own verdict, computed from verification results,
 * never on what the agent or the answer says. What it releases is the migration file from the
 * workspace of the task that passed, with its hash in the audit.
 */
export function releaseGate(board: BoardOf, workspaceFor: (seat: Seat) => string): Release {
  const verdict = runVerdict(board);
  if (!verdict.verified || !verdict.winningTaskId || !verdict.winningExecutor) {
    const why = board.status !== 'finished' ? `the run ${board.status}` : verdict.failedCriteria.length ? `failed: ${verdict.failedCriteria.join(', ')}` : 'nothing was verified';
    return { released: false, verdict, reason: `gate shut: ${why}`, files: [] };
  }
  const path = join(workspaceFor(verdict.winningExecutor), MIGRATION_FILE);
  if (!existsSync(path)) return { released: false, verdict, reason: `gate shut: ${MIGRATION_FILE} is missing`, files: [] };
  const script = readFileSync(path, 'utf8');
  const sha256 = createHash('sha256').update(script).digest('hex');
  return {
    released: true,
    verdict,
    reason: `released: every check of ${verdict.winningTaskId} passed`,
    sha256,
    files: [
      { path: 'migrate.mjs', content: script },
      { path: 'apply.mjs', content: APPLY },
      { path: 'AUDIT.md', content: audit(board, verdict, sha256) },
    ],
  };
}

const MARK: Record<string, string> = { pass: '✅', fail: '❌', error: '❌', unverifiable: '⚪' };

function audit(board: BoardOf, verdict: RunVerdict, sha256: string): string {
  const task = board.tasks.find((t) => t.taskId === verdict.winningTaskId)!;
  const attempt = task.attempts[task.attempts.length - 1]!;
  const all = [...task.criteria.map((c) => ({ c, sealed: false })), ...task.sealed.map((c) => ({ c, sealed: true }))];
  const rows = all.map(({ c, sealed }) => {
    const r = attempt.verify?.results.find((x) => x.criterionId === c.id);
    return `| ${MARK[r?.status ?? ''] ?? '·'} | ${c.id}${sealed ? ' (sealed)' : ''} | ${c.description} | ${r?.message ?? ''} |`;
  });
  const earlier = task.attempts.slice(0, -1).map((a) => `- attempt ${a.attempt}: ${a.verify?.passed ? 'passed' : 'did not pass'}${a.verify ? ` (${a.verify.results.filter((r) => r.status === 'fail' || r.status === 'error').map((r) => r.criterionId).join(', ')})` : ''}`);
  return [
    `# Migration release audit`,
    ``,
    `- run: \`${board.runId}\` (replay: \`pnpm taiyi replay ${board.runId}\`)`,
    `- released task: ${task.taskId}, attempt ${attempt.attempt}, verified at event #${attempt.verifySeq ?? '?'}`,
    `- migrate.mjs sha256: \`${sha256}\``,
    `- the agent never had access to production; it worked on a snapshot copy, and the verifier replayed the migration on a fresh copy`,
    ``,
    `| | criterion | what it checks | result |`,
    `|---|---|---|---|`,
    ...rows,
    ``,
    ...(earlier.length ? [`Earlier attempts that were not released:`, ...earlier, ``] : []),
    `⚪ marks what no program can check. Read it before applying: it is the part a person still has to judge.`,
    ``,
  ].join('\n');
}

/** Write a release to disk. Refuses a shut gate. */
export function writeRelease(dir: string, release: Release): void {
  if (!release.released) throw new Error(release.reason);
  mkdirSync(dir, { recursive: true });
  for (const f of release.files) writeFileSync(join(dir, f.path), f.content, 'utf8');
}
