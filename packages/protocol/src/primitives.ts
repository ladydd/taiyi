import { z } from 'zod';

export const Seat = z.enum(['yin', 'yang']);
export type Seat = z.infer<typeof Seat>;

export const Actor = z.enum(['yin', 'yang', 'user', 'dojo', 'verifier']);
export type Actor = z.infer<typeof Actor>;

export const Purpose = z.enum([
  'yin.plan',
  'yin.rule',
  'yin.replan',
  'yin.answer',
  'yin.adjudicate',
  'yin.assess',
  'yin.execute',
  'yang.assess',
  'yang.execute',
  'yang.review',
]);
export type Purpose = z.infer<typeof Purpose>;

/** True when `p` is a relative path that cannot climb out of its root. */
export function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(p) || p.startsWith('/') || p.startsWith('\\')) return false;
  return !p.split(/[\\/]+/).includes('..');
}

/** A workspace-relative path. Absolute paths and `..` segments are rejected at the schema level. */
export const RelPath = z
  .string()
  .min(1)
  .max(512)
  .refine(isSafeRelativePath, {
    message: 'must be a relative path inside the workspace, without ".." segments',
  });

export const Id = z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/, 'must be 1-40 chars of [A-Za-z0-9_.-]');

export const SeqPointer = z.number().int().positive();

/**
 * Node options that would loosen or bypass the permission model the dojo runs `node` under
 * (or preload code before it). Neither seat may pass them; both gates and seats enforce this.
 */
const LOOSENING_NODE_ARG =
  /^(--(allow-|permission|experimental-permission|no-permission|import|require|loader|experimental-loader|env-file|experimental-default-type|disable-warning=ExperimentalWarning|inspect|debug)|-r)/;

export function unsafeNodeArgs(args: readonly string[]): string[] {
  return args.filter((a) => LOOSENING_NODE_ARG.test(a));
}
