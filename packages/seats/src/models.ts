import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { openaiCompatible, scripted, type ChatModel, type Script } from '@taiyi/llm';

// Seats owns model construction, so upper layers get the scripted model (for demos) from here.
export { scripted, type Script, type ScriptedModel, type ChatModel } from '@taiyi/llm';
import type { Seat } from '@taiyi/protocol';

/*
 * Seat configuration. Each seat has its own model settings. Nothing here says which seat is
 * "strong": both seats may use the same model, or the roles may be swapped.
 */

const OpenAISeat = z.strictObject({
  provider: z.literal('openai-compatible'),
  baseUrl: z.string().url(),
  model: z.string().min(1),
  apiKeyEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/, 'must be an environment variable name like DEEPSEEK_API_KEY'),
  temperature: z.number().min(0).max(2).optional(),
  extraBody: z.record(z.string(), z.unknown()).optional(),
  echoProviderFields: z.boolean().optional(),
});

const ScriptedSeat = z.strictObject({
  provider: z.literal('scripted'),
  script: z.string().min(1).describe('Path to a JSON script file'),
  temperature: z.number().optional(),
});

export const SeatConfig = z.discriminatedUnion('provider', [OpenAISeat, ScriptedSeat]);
export type SeatConfig = z.infer<typeof SeatConfig>;

export class MissingApiKeyError extends Error {
  constructor(seat: Seat, env: string) {
    super(`seat "${seat}" needs the environment variable ${env} (its API key) to be set`);
    this.name = 'MissingApiKeyError';
  }
}

export function buildSeatModel(seat: Seat, cfg: SeatConfig, env: NodeJS.ProcessEnv = process.env): ChatModel {
  if (cfg.provider === 'scripted') {
    const script = JSON.parse(readFileSync(cfg.script, 'utf8')) as Script;
    return scripted(script, `scripted:${seat}`);
  }
  const apiKey = env[cfg.apiKeyEnv];
  if (!apiKey) throw new MissingApiKeyError(seat, cfg.apiKeyEnv);
  return openaiCompatible({
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    apiKey,
    ...(cfg.extraBody ? { extraBody: cfg.extraBody } : {}),
    ...(cfg.echoProviderFields !== undefined ? { echoProviderFields: cfg.echoProviderFields } : {}),
  });
}

export function buildSeatModels(seats: Record<Seat, SeatConfig>, env: NodeJS.ProcessEnv = process.env): Record<Seat, ChatModel> {
  return { yin: buildSeatModel('yin', seats.yin, env), yang: buildSeatModel('yang', seats.yang, env) };
}
