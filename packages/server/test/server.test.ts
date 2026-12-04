import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runVerdict } from '@taiyi/modes';
import type { TaiyiEvent } from '@taiyi/protocol';
import { scripted } from '@taiyi/seats';
import { ConfigError, RunManager, configSnapshot, createApp, demoScript, formatEvent, parseConfig } from '../src/index';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const openaiSeat = { provider: 'openai-compatible', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro', apiKeyEnv: 'DEEPSEEK_API_KEY' };

describe('config', () => {
  it('applies defaults and keeps both seats free (same model on both is fine)', () => {
    const cfg = parseConfig({ seats: { yin: openaiSeat, yang: openaiSeat } }, '/tmp/x');
    expect(cfg.mode.budgets.maxDissentRounds).toBe(1);
    expect(cfg.yang.commands).toEqual(['node']);
    expect(cfg.server.host).toBe('127.0.0.1');
  });

  it('refuses anything that looks like a secret, anywhere', () => {
    expect(() => parseConfig({ seats: { yin: { ...openaiSeat, apiKey: 'sk-123' }, yang: openaiSeat } })).toThrow(/looks like a secret.*apiKeyEnv/);
    expect(() => parseConfig({ seats: { yin: openaiSeat, yang: { ...openaiSeat, extraBody: { token: 'x' } } } })).toThrow(ConfigError);
  });

  it('rejects unknown fields and bad env names', () => {
    expect(() => parseConfig({ seats: { yin: openaiSeat, yang: openaiSeat }, extra: 1 })).toThrow(/invalid config/);
    expect(() => parseConfig({ seats: { yin: { ...openaiSeat, apiKeyEnv: 'sk-live-123' }, yang: openaiSeat } })).toThrow(/environment variable name/);
  });

  it('the snapshot written into run.started holds no key material', () => {
    process.env.DEEPSEEK_API_KEY = 'sk-never-in-logs';
    try {
      const cfg = parseConfig({ seats: { yin: openaiSeat, yang: openaiSeat } });
      expect(JSON.stringify(configSnapshot(cfg))).not.toContain('sk-never-in-logs');
    } finally {
      delete process.env.DEEPSEEK_API_KEY;
    }
  });
});

function demoManager() {
  const dataDir = mkdtempSync(join(tmpdir(), 'taiyi-server-'));
  dirs.push(dataDir);
  const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } }, dataDir });
  return new RunManager(cfg, () => {
    const s = demoScript();
    return { yin: scripted(s), yang: scripted(s) };
  });
}

async function readSSE(res: Response): Promise<{ id?: string; event?: string; data: string }[]> {
  const text = await res.text();
  return text
    .split('\n\n')
    .filter((b) => b.trim())
    .map((block) => {
      const msg: { id?: string; event?: string; data: string } = { data: '' };
      for (const line of block.split('\n')) {
        if (line.startsWith('id:')) msg.id = line.slice(3).trim();
        else if (line.startsWith('event:')) msg.event = line.slice(6).trim();
        else if (line.startsWith('data:')) msg.data += line.slice(5).trim();
      }
      return msg;
    });
}

describe('HTTP + SSE', () => {
  it('starts a run, streams every event to the end, and serves the board', async () => {
    const manager = demoManager();
    const app = createApp(manager);
    const start = await app.request('/runs', { method: 'POST', body: JSON.stringify({ prompt: 'slugify please' }), headers: { 'content-type': 'application/json' } });
    expect(start.status).toBe(201);
    const { runId } = (await start.json()) as { runId: string };

    const events = await readSSE(await app.request(`/runs/${runId}/events`));
    const kinds = events.map((e) => e.event);
    expect(kinds[0]).toBe('run.started');
    expect(kinds[kinds.length - 1]).toBe('run.finished');
    expect(events.map((e) => Number(e.id))).toEqual(events.map((_, i) => i + 1)); // seq is the SSE id, contiguous

    const board = (await (await app.request(`/runs/${runId}/board`)).json()) as { status: string; answer: { claims: { status: string }[] } };
    expect(board.status).toBe('finished');
    expect(board.answer.claims.map((c) => c.status)).toEqual(['verified', 'unverified']);

    const list = (await (await app.request('/runs')).json()) as { runId: string; status: string }[];
    expect(list.find((r) => r.runId === runId)?.status).toBe('finished');
  });

  it('resumes from Last-Event-ID without gaps or duplicates (finished run, read from disk)', async () => {
    const manager = demoManager();
    const { runId, done } = manager.start('slugify please');
    await done;
    const app = createApp(manager);
    const all = await readSSE(await app.request(`/runs/${runId}/events`));
    const tail = await readSSE(await app.request(`/runs/${runId}/events`, { headers: { 'Last-Event-ID': '10' } }));
    expect(tail.map((e) => Number(e.id))).toEqual(all.slice(10).map((e) => Number(e.id)));
    const fromQ = await readSSE(await app.request(`/runs/${runId}/events?from=5`));
    expect(Number(fromQ[0]!.id)).toBe(5);
  });

  it('accepts input files and refuses escaping paths', async () => {
    const app = createApp(demoManager());
    const post = (body: unknown) => app.request('/runs', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    expect((await post({ prompt: 'p', inputs: [{ path: '../evil.txt', content: 'x' }] })).status).toBe(400);
    expect((await post({ prompt: 'p', inputs: [{ path: 'a.txt', content: 'x' }, { path: 'a.txt', content: 'y' }] })).status).toBe(400);
    const ok = await post({ prompt: 'p', inputs: [{ path: 'data/a.txt', content: 'hello' }] });
    expect(ok.status).toBe(201);
    const { runId } = (await ok.json()) as { runId: string };
    const first = (await readSSE(await app.request(`/runs/${runId}/events`)))[0]!;
    expect(JSON.parse(first.data).payload.inputs).toEqual([{ path: 'data/a.txt', bytes: 5 }]);
  });

  it('start() takes per-run options and hands back the run directory and workspaces', async () => {
    const manager = demoManager();
    const run = manager.start('slugify please', { budgets: { maxToolSteps: 15 }, commands: [], verifyCommands: ['node'], context: 'CTX-91' });
    const board = await run.done;
    expect(board.status).toBe('finished');
    expect(run.runDir).toBe(join(manager.cfg.dataDir, 'runs', run.runId));
    expect(existsSync(join(run.workspaceFor('yang'), 'src', 'slugify.ts'))).toBe(true);
    expect(runVerdict(board)).toMatchObject({ verified: true, winningTaskId: 'T1', winningExecutor: 'yang' });
    const started = run.log.read()[0] as TaiyiEvent<'run.started'>;
    expect(started.payload.prompt).toBe('slugify please');
    expect(started.payload.context).toBe('CTX-91');
    // the snapshot records what the run really used
    expect(started.payload.config).toMatchObject({ mode: { budgets: { maxToolSteps: 15, maxChallenges: 1 } }, yang: { commands: [] }, verifier: { commands: ['node'] } });
  });

  it('validates input and ids', async () => {
    const app = createApp(demoManager());
    expect((await app.request('/runs', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status).toBe(400);
    expect((await app.request('/runs', { method: 'POST', body: 'nope' })).status).toBe(400);
    expect((await app.request('/runs/..%2F..%2Fetc/board')).status).toBe(404);
    expect((await app.request('/runs/zzzzzzzzz-00000000/events')).status).toBe(404);
  });
});

describe('terminal printer', () => {
  it('shows S-line direction and the two gates', () => {
    const base = { runId: 'r', ts: 't' };
    expect(formatEvent({ ...base, seq: 1, kind: 's.dissent', actor: 'yang', payload: { taskId: 'T1', attempt: 1, round: 1, kind: 'clarify', reason: 'q' } })).toContain('◀═══');
    expect(formatEvent({ ...base, seq: 2, kind: 'gate.assess', actor: 'yang', payload: { taskId: 'T1', attempt: 1, round: 0, verdict: { verdict: 'accept' } } })).toContain('[嘴]');
    expect(formatEvent({ ...base, seq: 3, kind: 'gate.verify', actor: 'verifier', payload: { taskId: 'T1', attempt: 1, passed: true, durationMs: 1, results: [] } })).toContain('[手]');
  });
});
