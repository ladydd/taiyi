import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Criterion, Fixture, VerifyReport, VerifyResult } from '@taiyi/protocol';
import { runCheck } from './executors';
import { nodeSpawner, type Spawner } from './spawn';

/*
 * The hand inside yin. verify() looks at reality, not at yang's report: its signature does not
 * even accept a delivery. It works on a copy of the workspace with the exam (fixtures)
 * re-materialised on top, so yang cannot have edited the exam.
 */

export interface VerifyInput {
  taskId: string;
  attempt: number;
  /** yang's workspace */
  workspace: string;
  /** scratch copy for this attempt; wiped and recreated */
  verifyDir: string;
  tmpDir: string;
  criteria: readonly Criterion[];
  fixtures: readonly Fixture[];
  commandAllowlist: readonly string[];
  spawner?: Spawner;
  signal?: AbortSignal;
}

export function prepareVerifyCopy(workspace: string, verifyDir: string, fixtures: readonly Fixture[]): void {
  rmSync(verifyDir, { recursive: true, force: true });
  mkdirSync(verifyDir, { recursive: true });
  if (existsSync(workspace)) cpSync(workspace, verifyDir, { recursive: true });
  materializeFixtures(verifyDir, fixtures);
}

/** Write fixtures into `dir`, overwriting anything at the same path. Paths are already validated by the protocol. */
export function materializeFixtures(dir: string, fixtures: readonly Fixture[]): void {
  for (const f of fixtures) {
    const p = resolve(dir, f.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, f.content, 'utf8');
  }
}

export async function verify(input: VerifyInput): Promise<VerifyReport> {
  const started = Date.now();
  prepareVerifyCopy(input.workspace, input.verifyDir, input.fixtures);
  mkdirSync(input.tmpDir, { recursive: true });
  const ctx = {
    dir: input.verifyDir,
    commandAllowlist: input.commandAllowlist,
    spawner: input.spawner ?? nodeSpawner,
    tmpDir: input.tmpDir,
    ...(input.signal ? { signal: input.signal } : {}),
  };
  const results: VerifyResult[] = [];
  for (const c of input.criteria) {
    if (c.check.kind === 'unverifiable') {
      results.push({ criterionId: c.id, status: 'unverifiable', message: c.check.reason });
      continue;
    }
    const out = await runCheck(c.check, ctx);
    results.push({ criterionId: c.id, ...out });
  }
  const verifiable = results.filter((r) => r.status !== 'unverifiable');
  return {
    taskId: input.taskId,
    attempt: input.attempt,
    results,
    passed: verifiable.length > 0 && verifiable.every((r) => r.status === 'pass'),
    durationMs: Date.now() - started,
  };
}
