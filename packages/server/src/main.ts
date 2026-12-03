import { serve as honoServe } from '@hono/node-server';
import { createApp } from './app';
import { RunManager } from './runs';
import type { TaiyiConfig } from './config';

export async function serve(cfg: TaiyiConfig): Promise<void> {
  const manager = new RunManager(cfg);
  const app = createApp(manager);
  await new Promise<void>((resolve) => {
    honoServe({ fetch: app.fetch, hostname: cfg.server.host, port: cfg.server.port }, (info) => {
      console.log(`☯ 太一 Taiyi listening on http://${cfg.server.host}:${info.port}`);
      resolve();
    });
  });
}
