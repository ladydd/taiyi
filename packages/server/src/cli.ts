import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadRun, projectBoard } from '@taiyi/dojo';
import { scripted } from '@taiyi/seats';
import { RunManager } from './runs';
import { ConfigError, loadConfig, parseConfig, type TaiyiConfig } from './config';
import { DEMO_PROMPT, demoScript } from './demo';
import { formatAnswer, formatEvent } from './print';

const USAGE = `太一 Taiyi

Usage:
  taiyi demo                      offline walkthrough with scripted models (no API key needed)
  taiyi run "<prompt>"            run one 太极 call with the models in taiyi.config.json
  taiyi run --prompt-file <path>  same, prompt read from a UTF-8 file
  taiyi replay <runId>            replay a finished run from its event log
  taiyi serve                     start the HTTP + SSE server

Options:
  --config <path>                 config file (default: ./taiyi.config.json)
`;

function arg(name: string, argv: string[]): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function repoRoot(): string {
  // pnpm runs package scripts from the package directory; config and data live at the repo root.
  return resolve(process.env.INIT_CWD ?? process.cwd());
}

function config(argv: string[]): TaiyiConfig {
  return loadConfig(resolve(repoRoot(), arg('--config', argv) ?? 'taiyi.config.json'));
}

async function runAndPrint(manager: RunManager, prompt: string): Promise<number> {
  const { runId, done, log } = manager.start(prompt);
  log.subscribe(1, (e) => {
    const s = formatEvent(e);
    if (s) console.log(s);
  });
  const stop = () => manager.abort(runId, 'interrupted (Ctrl+C)');
  process.once('SIGINT', stop);
  const board = await done;
  process.off('SIGINT', stop);
  console.log(`\nrun ${runId} → ${board.status}. Event log: ${join(manager.cfg.dataDir, 'runs', runId, 'events.jsonl')}`);
  return board.status === 'finished' ? 0 : 1;
}

/** Load API keys from a git-ignored .env at the repo root, if present. Existing env vars win. */
function loadDotEnv(): void {
  const p = join(repoRoot(), '.env');
  if (!existsSync(p)) return;
  const before = { ...process.env };
  process.loadEnvFile(p);
  for (const [k, v] of Object.entries(before)) process.env[k] = v;
}

export async function main(argv: string[]): Promise<number> {
  loadDotEnv();
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'demo': {
      const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } } }, repoRoot());
      const script = demoScript();
      const manager = new RunManager(cfg, () => ({ yin: scripted(script, 'scripted-yin'), yang: scripted(script, 'scripted-yang') }));
      return runAndPrint(manager, DEMO_PROMPT);
    }
    case 'run': {
      const promptFile = arg('--prompt-file', rest);
      const prompt = promptFile
        ? readFileSync(resolve(repoRoot(), promptFile), 'utf8').trim()
        : rest.filter((a, i) => !a.startsWith('--') && rest[i - 1] !== '--config').join(' ').trim();
      if (!prompt) {
        console.error('usage: taiyi run "<prompt>"');
        return 2;
      }
      return runAndPrint(new RunManager(config(rest)), prompt);
    }
    case 'replay': {
      const runId = rest[0];
      if (!runId) {
        console.error('usage: taiyi replay <runId>');
        return 2;
      }
      const cfgPath = resolve(repoRoot(), arg('--config', rest) ?? 'taiyi.config.json');
      const dataDir = existsSync(cfgPath) ? loadConfig(cfgPath).dataDir : resolve(repoRoot(), '.taiyi');
      const { events } = loadRun(join(dataDir, 'runs', runId));
      for (const e of events) {
        const s = formatEvent(e);
        if (s) console.log(s);
      }
      const board = projectBoard(events);
      console.log(`\nreplayed ${events.length} events → ${board.status}`);
      if (board.answer && !events.some((e) => e.kind === 'run.answer')) console.log(formatAnswer(board.answer));
      return 0;
    }
    case 'serve': {
      const { serve } = await import('./main');
      await serve(config(rest));
      return new Promise<number>(() => {}); // keep running
    }
    default:
      console.log(USAGE);
      return cmd ? 2 : 0;
  }
}

const isMain = process.argv[1] && /cli\.(ts|js|mjs)$/.test(process.argv[1]);
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e instanceof ConfigError ? `config error: ${e.message}` : e);
      process.exit(1);
    });
}
