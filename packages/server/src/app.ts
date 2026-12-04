import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { projectBoard } from '@taiyi/dojo';
import { MODE_IDS } from '@taiyi/modes';
import { InputFile, isTerminal, type TaiyiEvent } from '@taiyi/protocol';
import type { RunManager } from './runs';

const StartRun = z.strictObject({
  prompt: z.string().trim().min(1).max(50_000),
  mode: z.enum(MODE_IDS).optional(),
  inputs: z
    .array(InputFile)
    .max(20)
    .refine((xs) => xs.reduce((n, x) => n + x.content.length, 0) <= 2_000_000, 'inputs may total at most 2 MB')
    .refine((xs) => new Set(xs.map((x) => x.path)).size === xs.length, 'input paths must be unique')
    .optional(),
});

const HEARTBEAT_MS = 15_000;

export function createApp(manager: RunManager): Hono {
  const app = new Hono();
  app.use('*', cors({ origin: manager.cfg.server.corsOrigins, allowMethods: ['GET', 'POST'] }));

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/runs', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'body must be JSON: { "prompt": "..." }' }, 400);
    }
    const r = StartRun.safeParse(body);
    if (!r.success) return c.json({ error: r.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`).join('; ') }, 400);
    const { runId, done } = manager.start(r.data.prompt, {
      ...(r.data.mode ? { mode: r.data.mode } : {}),
      ...(r.data.inputs ? { inputs: r.data.inputs } : {}),
    });
    done.catch(() => {}); // failures are recorded as run.failed events
    return c.json({ runId }, 201);
  });

  app.get('/runs', (c) => c.json(manager.list()));

  app.get('/runs/:id/board', (c) => {
    const log = manager.getLog(c.req.param('id'));
    if (!log) return c.json({ error: 'run not found' }, 404);
    return c.json(projectBoard(log.read()));
  });

  app.post('/runs/:id/abort', (c) => {
    const id = c.req.param('id');
    if (!manager.getLog(id)) return c.json({ error: 'run not found' }, 404);
    return manager.abort(id) ? c.json({ aborted: true }) : c.json({ error: 'run is not live' }, 409);
  });

  app.get('/runs/:id/events', (c) => {
    const id = c.req.param('id');
    const log = manager.getLog(id);
    if (!log) return c.json({ error: 'run not found' }, 404);
    const lastId = Number(c.req.header('Last-Event-ID'));
    const fromQ = Number(c.req.query('from'));
    const from = Number.isInteger(lastId) && lastId > 0 ? lastId + 1 : Number.isInteger(fromQ) && fromQ > 0 ? fromQ : 1;

    return streamSSE(c, async (stream) => {
      const queue: TaiyiEvent[] = [];
      let wake: (() => void) | undefined;
      let closed = false;
      const unsubscribe = log.subscribe(from, (e) => {
        queue.push(e);
        wake?.();
      });
      stream.onAbort(() => {
        closed = true;
        wake?.();
      });
      // A finished run that has nothing left to send closes right away.
      const alreadyOver = () => log.read().some((e) => isTerminal(e.kind)) && queue.length === 0;
      try {
        while (!closed) {
          if (queue.length === 0) {
            if (alreadyOver()) break;
            let heartbeat: ReturnType<typeof setTimeout> | undefined;
            await new Promise<void>((r) => {
              wake = r;
              heartbeat = setTimeout(r, HEARTBEAT_MS);
            });
            // woken early by an event or a closed connection: drop the pending heartbeat timer
            clearTimeout(heartbeat);
            wake = undefined;
            if (queue.length === 0 && !closed) await stream.writeSSE({ event: 'ping', data: '{}' });
            continue;
          }
          const e = queue.shift()!;
          await stream.writeSSE({ id: String(e.seq), event: e.kind, data: JSON.stringify(e) });
          if (isTerminal(e.kind)) break;
        }
      } finally {
        unsubscribe();
      }
    });
  });

  return app;
}
