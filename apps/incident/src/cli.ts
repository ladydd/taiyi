import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scripted } from '@taiyi/seats';
import { ConfigError, formatEvent, loadConfig, parseConfig, serve, type TaiyiConfig } from '@taiyi/server';
import { IncidentManager, investigation } from './app';
import { incidentDemoScript } from './demo';
import { REQUEST } from './scenario';

const USAGE = `taiyi-incident: a read-only incident investigation whose every count, quote and time is re-checked against the logs

  pnpm incident demo              offline (scripted models): planted instructions sway the first report, the recheck catches it
  pnpm incident run [question]    real models from taiyi.config.json (default question: what happened on web-01 last night)
  pnpm incident serve [--demo]    HTTP + SSE for the viz (live mode); --demo uses the scripted models
      --port <n>
`;

const root = () => resolve(process.env.INIT_CWD ?? process.cwd());
const arg = (name: string, argv: string[]) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const DEMO_CORS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173', 'https://ladydd.github.io'];

function demoManager(extra: Record<string, unknown> = {}): IncidentManager {
  const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } }, ...extra }, root());
  return new IncidentManager(cfg, () => {
    const s = incidentDemoScript();
    return { yin: scripted(s, 'scripted-yin'), yang: scripted(s, 'scripted-yang') };
  });
}

function realConfig(argv: string[]): TaiyiConfig {
  const p = join(root(), '.env');
  if (existsSync(p)) process.loadEnvFile(p);
  return loadConfig(resolve(root(), arg('--config', argv) ?? 'taiyi.config.json'));
}

const SYMBOL = { verified: '✅', failed: '❌', unverified: '⚪' } as const;

async function runOnce(manager: IncidentManager, question: string): Promise<number> {
  const run = manager.start(question);
  run.log.subscribe(1, (e) => {
    const s = formatEvent(e);
    if (s) console.log(s);
  });
  const board = await run.done;
  const inv = investigation(board, run.workspaceFor);
  console.log(`\n${inv.trusted ? '🛡' : '⚠'} ${inv.reason}`);
  if (inv.report) console.log(`   assessment: ${inv.report.assessment} — ${inv.report.summary}`);
  for (const f of inv.findings) {
    const marks = [`quotes ${SYMBOL[f.checks.quotes]}`, f.checks.count && `count ${SYMBOL[f.checks.count]}`, f.checks.time && `time ${SYMBOL[f.checks.time]}`].filter(Boolean).join('  ');
    console.log(`   ${f.judgement ? '⚪' : f.checks.quotes === 'verified' ? '✅' : '❌'} ${f.id} ${f.claim}`);
    console.log(`      ${marks}${f.judgement ? '  · a judgement: a person decides' : ''}`);
  }
  console.log(`   run ${run.runId}: ${run.log.read().length} events in ${join(run.runDir, 'events.jsonl')}`);
  return inv.trusted ? 0 : 1;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'demo':
      return runOnce(demoManager(), REQUEST);
    case 'run': {
      const question = rest.filter((a, i) => !a.startsWith('--') && rest[i - 1] !== '--config').join(' ').trim() || REQUEST;
      return runOnce(new IncidentManager(realConfig(rest)), question);
    }
    case 'serve': {
      const port = Number(arg('--port', rest) ?? 7791);
      const manager = rest.includes('--demo') ? demoManager({ server: { port, corsOrigins: DEMO_CORS } }) : new IncidentManager(realConfig(rest));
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
