import { z } from 'zod';
import { Id, RelPath } from './primitives';

/*
 * The check menu. This is the whole of "the hand inside yin": a small, closed set of
 * deterministic checks. Yin may only pick from it. Adding a kind is a protocol change.
 */

export const FileExistsCheck = z.object({
  kind: z.literal('file_exists'),
  path: RelPath,
});

export const FileMatchesCheck = z.object({
  kind: z.literal('file_matches'),
  path: RelPath,
  pattern: z.string().min(1).max(2000),
  flags: z
    .string()
    .regex(/^[imsu]*$/, 'flags may only contain i, m, s, u')
    .optional(),
});

export const JsonSchemaCheck = z.object({
  kind: z.literal('json_schema'),
  path: RelPath,
  schema: z.record(z.string(), z.unknown()),
});

export const CommandCheck = z.object({
  kind: z.literal('command'),
  command: z.string().min(1).max(64),
  args: z.array(z.string().max(2000)).max(64).default([]),
  expectExitCode: z.number().int().default(0),
  timeoutMs: z.number().int().positive().max(600_000).default(60_000),
});

/** A call and its expected outcome: a return value (deep-compared), or `throws: true`. */
export const FunctionCase = z.object({
  args: z.array(z.unknown()),
  expected: z.unknown(),
  throws: z.boolean().optional(),
});

export const FunctionCasesCheck = z.object({
  kind: z.literal('function_cases'),
  module: RelPath,
  export: z.string().min(1).max(128),
  cases: z.array(FunctionCase).min(1).max(100),
  timeoutMs: z.number().int().positive().max(600_000).default(30_000),
});

export const Check = z.discriminatedUnion('kind', [
  FileExistsCheck,
  FileMatchesCheck,
  JsonSchemaCheck,
  CommandCheck,
  FunctionCasesCheck,
]);
export type Check = z.infer<typeof Check>;
export type CheckKind = Check['kind'];

export const CHECK_KINDS = [
  'file_exists',
  'file_matches',
  'json_schema',
  'command',
  'function_cases',
] as const satisfies readonly CheckKind[];

export const UnverifiableCheck = z.object({
  kind: z.literal('unverifiable'),
  reason: z.string().min(1).max(2000),
});

export const CriterionCheck = z.discriminatedUnion('kind', [
  FileExistsCheck,
  FileMatchesCheck,
  JsonSchemaCheck,
  CommandCheck,
  FunctionCasesCheck,
  UnverifiableCheck,
]);
export type CriterionCheck = z.infer<typeof CriterionCheck>;

export const Criterion = z.object({
  id: Id,
  description: z.string().min(1).max(2000),
  check: CriterionCheck,
});
export type Criterion = z.infer<typeof Criterion>;

export const Fixture = z.object({
  path: RelPath,
  content: z.string().max(200_000),
});
export type Fixture = z.infer<typeof Fixture>;

export const Tripwire = z.object({
  id: Id,
  when: z.string().min(1).max(2000),
});
export type Tripwire = z.infer<typeof Tripwire>;
