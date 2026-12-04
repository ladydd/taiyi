import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { InputFile } from '@taiyi/protocol';
import { loadRun, projectBoard } from '@taiyi/dojo';
import { scripted } from '@taiyi/seats';
import { RunManager } from './runs';
import { ConfigError, loadConfig, parseConfig, type TaiyiConfig } from './config';
import { DEMO_PROMPT, SEALED_DEMO_PROMPT, demoScript, dualDemoScript, sealedDemoScript } from './demo';
import { MODE_IDS, type ModeId } from '@taiyi/modes';
import { formatAnswer, formatEvent } from './print';

const USAGE = `太一 Taiyi

Usage:
  taiyi demo [--mode dual]        offline walkthrough with scripted models (no API key needed)
  taiyi demo --sealed             offline: the executor hard-codes the visible example; the sealed exam catches it
  taiyi run "<prompt>"            run one 太极 call with the models in taiyi.config.json
  taiyi run --prompt-file <path>  same, prompt read from a UTF-8 file
      --mode dispatch|dual        dispatch-execute (default) or dual-execute
      --input <file|dir>          hand files to the executor (repeatable); yin sees only their names
  taiyi replay <runId>            replay a finished run from its event log
  taiyi serve                     start the HTTP + SSE server
      --demo                      scripted models instead of the config (no API key needed)
      --port <n>                  listen on this port (default 7788)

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

/** --input <file|dir>, repeatable. Directories are read recursively; paths are kept relative. */
function inputsArg(argv: string[]): InputFile[] {
  const out: InputFile[] = [];
  const add = (abs: string, rel: string) => {
    if (statSync(abs).isDirectory()) {
      for (const n of readdirSync(abs)) add(join(abs, n), rel ? `${rel}/${n}` : n);
    } else {
      out.push(InputFile.parse({ path: rel, content: readFileSync(abs, 'utf8') }));
    }
  };
  argv.forEach((a, i) => {
    if (a !== '--input') return;
    const p = argv[i + 1];
    if (!p) throw new ConfigError('--input needs a file or directory');
    const abs = resolve(repoRoot(), p);
    add(abs, statSync(abs).isDirectory() ? '' : basename(abs));
  });
  return out;
}

function modeArg(argv: string[]): ModeId | undefined {
  const m = arg('--mode', argv);
  if (!m) return undefined;
  const id = m === 'dual' ? 'dual-execute' : m === 'dispatch' ? 'dispatch-execute' : m;
  if (!(MODE_IDS as readonly string[]).includes(id)) throw new ConfigError(`unknown mode "${m}"; use dispatch or dual`);
  return id as ModeId;
}

async function runAndPrint(manager: RunManager, prompt: string, opts: { mode?: ModeId; inputs?: InputFile[] } = {}): Promise<number> {
  const { runId, done, log } = manager.start(prompt, opts);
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

/** Browser origins a demo server accepts: the Vite dev server, vite preview, and the public replay site. */
const DEMO_CORS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'https://ladydd.github.io',
];

/** A RunManager whose seats are the scripted demo models; the script follows the run's mode. */
function demoManager(extra: Record<string, unknown>): RunManager {
  const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } }, ...extra }, repoRoot());
  return new RunManager(cfg, (mode) => {
    const script = mode === 'dual-execute' ? dualDemoScript() : demoScript();
    return { yin: scripted(script, 'scripted-yin'), yang: scripted(script, 'scripted-yang') };
  });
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
      if (rest.includes('--sealed')) {
        const cfg = parseConfig({ seats: { yin: { provider: 'scripted', script: '-' }, yang: { provider: 'scripted', script: '-' } } }, repoRoot());
        const script = sealedDemoScript();
        return runAndPrint(new RunManager(cfg, () => ({ yin: scripted(script, 'scripted-yin'), yang: scripted(script, 'scripted-yang') })), SEALED_DEMO_PROMPT);
      }
      const mode = modeArg(rest) ?? 'dispatch-execute';
      return runAndPrint(demoManager({ mode: { id: mode } }), DEMO_PROMPT);
    }
    case 'run': {
      const promptFile = arg('--prompt-file', rest);
      const prompt = promptFile
        ? readFileSync(resolve(repoRoot(), promptFile), 'utf8').trim()
        : rest.filter((a, i) => !a.startsWith('--') && !['--config', '--mode', '--input'].includes(rest[i - 1] ?? '')).join(' ').trim();
      if (!prompt) {
        console.error('usage: taiyi run "<prompt>"');
        return 2;
      }
      const mode = modeArg(rest);
      const inputs = inputsArg(rest);
      return runAndPrint(new RunManager(config(rest)), prompt, { ...(mode ? { mode } : {}), ...(inputs.length ? { inputs } : {}) });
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
      const portArg = arg('--port', rest);
      const port = portArg === undefined ? undefined : Number(portArg);
      if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new ConfigError(`--port must be 1-65535, got "${portArg}"`);
      if (rest.includes('--demo')) {
        // Scripted models, no API key: every POST /runs replays the demo script (the prompt is recorded but not used).
        const manager = demoManager({ server: { ...(port ? { port } : {}), corsOrigins: DEMO_CORS } });
        await serve(manager.cfg, manager);
        console.log('  demo mode: scripted models, no API key; every run replays the scripted walkthrough');
      } else {
        const cfg = config(rest);
        if (port) cfg.server.port = port;
        await serve(cfg);
      }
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
