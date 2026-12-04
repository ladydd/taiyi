import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { SeatConfig } from '@taiyi/seats';
import { DEFAULT_BUDGETS, MODE_IDS } from '@taiyi/modes';

/*
 * taiyi.config.json. Secrets never live here: only the *name* of the environment variable that holds
 * each key (apiKeyEnv). A field that looks like a key makes loading fail.
 */

const Budgets = z.strictObject({
  maxDissentRounds: z.number().int().min(0).max(10).default(DEFAULT_BUDGETS.maxDissentRounds),
  maxRedispatch: z.number().int().min(0).max(10).default(DEFAULT_BUDGETS.maxRedispatch),
  maxTasks: z.number().int().min(1).max(20).default(DEFAULT_BUDGETS.maxTasks),
  maxToolSteps: z.number().int().min(1).max(200).default(DEFAULT_BUDGETS.maxToolSteps),
  seatTimeoutMs: z.number().int().min(1000).max(3_600_000).default(DEFAULT_BUDGETS.seatTimeoutMs),
  maxChallenges: z.number().int().min(0).max(5).default(DEFAULT_BUDGETS.maxChallenges),
});

export const TaiyiConfig = z.strictObject({
  seats: z.strictObject({ yin: SeatConfig, yang: SeatConfig }),
  mode: z
    .strictObject({
      id: z.enum(MODE_IDS).default('dispatch-execute'),
      budgets: Budgets.prefault({}),
    })
    .prefault({}),
  yang: z
    .strictObject({
      commands: z.array(z.string().regex(/^[A-Za-z0-9_.-]+$/)).default(['node']),
      toolOutputMaxChars: z.number().int().min(200).max(100_000).default(4000),
      commandTimeoutMs: z.number().int().min(1000).max(600_000).default(60_000),
    })
    .prefault({}),
  /** The hand. Its programs default to yang.commands; set them apart to let the verifier run exam scripts an executor may not. */
  verifier: z
    .strictObject({
      commands: z.array(z.string().regex(/^[A-Za-z0-9_.-]+$/)).optional(),
    })
    .prefault({}),
  server: z
    .strictObject({
      host: z.string().default('127.0.0.1'),
      port: z.number().int().min(1).max(65535).default(7788),
      corsOrigins: z.array(z.string()).default(['http://localhost:5173', 'http://127.0.0.1:5173']),
    })
    .prefault({}),
  dataDir: z.string().default('.taiyi'),
});
export type TaiyiConfig = z.infer<typeof TaiyiConfig>;

const SECRET_KEY = /^(api[_-]?key|apikey|key|token|access[_-]?token|secret|password|authorization|bearer)$/i;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Throws if any object key anywhere in the config looks like it holds a secret. */
export function assertNoSecrets(raw: unknown, path: string[] = []): void {
  if (Array.isArray(raw)) raw.forEach((v, i) => assertNoSecrets(v, [...path, String(i)]));
  else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (SECRET_KEY.test(k)) {
        throw new ConfigError(`config field "${[...path, k].join('.')}" looks like a secret. Put the key in an environment variable and reference it with "apiKeyEnv".`);
      }
      assertNoSecrets(v, [...path, k]);
    }
  }
}

export function parseConfig(raw: unknown, baseDir = process.cwd()): TaiyiConfig {
  assertNoSecrets(raw);
  const r = TaiyiConfig.safeParse(raw);
  if (!r.success) {
    throw new ConfigError(`invalid config: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  }
  const cfg = r.data;
  // Relative paths in the config are relative to the config file.
  for (const seat of ['yin', 'yang'] as const) {
    const s = cfg.seats[seat];
    if (s.provider === 'scripted' && !isAbsolute(s.script)) s.script = resolve(baseDir, s.script);
  }
  if (!isAbsolute(cfg.dataDir)) cfg.dataDir = resolve(baseDir, cfg.dataDir);
  return cfg;
}

export function loadConfig(path: string): TaiyiConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError(`cannot read config file ${path}. Copy taiyi.config.example.json to taiyi.config.json and edit it.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${path} is not valid JSON: ${(e as Error).message}`);
  }
  return parseConfig(raw, dirname(resolve(path)));
}

/** What gets recorded in run.started. The config holds no secrets by construction; paths are trimmed. */
export function configSnapshot(cfg: TaiyiConfig): Record<string, unknown> {
  const seat = (s: TaiyiConfig['seats']['yin']) =>
    s.provider === 'scripted' ? { provider: 'scripted' } : { provider: s.provider, baseUrl: s.baseUrl, model: s.model, apiKeyEnv: s.apiKeyEnv, temperature: s.temperature };
  return {
    seats: { yin: seat(cfg.seats.yin), yang: seat(cfg.seats.yang) },
    mode: cfg.mode,
    yang: cfg.yang,
    ...(cfg.verifier.commands ? { verifier: { commands: cfg.verifier.commands } } : {}),
  };
}
