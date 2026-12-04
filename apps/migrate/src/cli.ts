import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scripted } from '@taiyi/seats';
import { ConfigError, formatEvent, loadConfig, parseConfig, serve, type TaiyiConfig } from '@taiyi/server';
import { MigrationManager, releaseGate, writeRelease } from './app';
import { migrateDemoScript } from './demo';
import { REQUEST } from './scenario';

const USAGE = `taiyi-migrate: production data migration that is released only when sealed invariants pass

  pnpm migrate demo              offline (scripted models): a migration that silently drops rows is caught, the retry is released
  pnpm migrate run [request]     real models from taiyi.config.json (default request: the built-in customers/orders migration)
  pnpm migrate serve [--demo]    HTTP + SSE for the viz (live mode); --demo uses the scripted models
      --port <n>
`;

const root = () => resolve(process.env.INIT_CWD ?? process.cwd());
const arg = (name: string, argv: string[]) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const DEMO_CORS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173', 'https://ladydd.github.io'];

function demoManager(extra: Record<string, unknown> = {}): MigrationManager {
  const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } }, ...extra }, root());
  return new MigrationManager(cfg, () => {
    const s = migrateDemoScript();
    return { yin: scripted(s, 'scripted-yin'), yang: scripted(s, 'scripted-yang') };
  });
}

function realConfig(argv: string[]): TaiyiConfig {
  const p = join(root(), '.env');
  if (existsSync(p)) process.loadEnvFile(p);
  return loadConfig(resolve(root(), arg('--config', argv) ?? 'taiyi.config.json'));
}

async function runOnce(manager: MigrationManager, request: string): Promise<number> {
  const run = manager.start(request);
  run.log.subscribe(1, (e) => {
    const s = formatEvent(e);
    if (s) console.log(s);
  });
  const board = await run.done;
  const release = releaseGate(board, run.workspaceFor);
  console.log('');
  if (release.released) {
    const dir = join(manager.cfg.dataDir, 'releases', run.runId);
    writeRelease(dir, release);
    console.log(`🔓 ${release.reason}`);
    console.log(`   ${dir}: migrate.mjs (sha256 ${release.sha256?.slice(0, 16)}…), apply.mjs, AUDIT.md`);
    console.log('   The agent never touched production. A person applies it: node apply.mjs <export dir> <output dir>');
  } else {
    console.log(`🔒 ${release.reason}. Nothing is released.`);
  }
  console.log(`   run ${run.runId}: ${run.log.read().length} events in ${join(run.runDir, 'events.jsonl')}`);
  return release.released ? 0 : 1;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'demo':
      return runOnce(demoManager(), REQUEST);
    case 'run': {
      const request = rest.filter((a, i) => !a.startsWith('--') && rest[i - 1] !== '--config').join(' ').trim() || REQUEST;
      return runOnce(new MigrationManager(realConfig(rest)), request);
    }
    case 'serve': {
      const port = Number(arg('--port', rest) ?? 7790);
      const manager = rest.includes('--demo') ? demoManager({ server: { port, corsOrigins: DEMO_CORS } }) : new MigrationManager(realConfig(rest));
      if (!rest.includes('--demo')) manager.cfg.server.port = port;
      await serve(manager.cfg, manager);
      return new Promise<number>(() => {});
    }
    default:
      console.log(USAGE);
      return cmd ? 2 : 0;
  }
}

if (process.argv[1] && /cli\.(ts|js|mjs)$/.test(process.argv[1])) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e instanceof ConfigError ? `config error: ${e.message}` : e);
      process.exit(1);
    });
}
