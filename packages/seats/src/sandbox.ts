import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxError';
  }
}

function samePrefix(child: string, root: string): boolean {
  if (process.platform === 'win32') {
    const c = child.toLowerCase();
    const r = root.toLowerCase();
    return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep);
  }
  return child === root || child.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** realpath of the longest existing prefix, with the non-existing remainder appended. */
function realpathLoose(p: string): string {
  let cur = p;
  const rest: string[] = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    rest.unshift(basename(cur));
    cur = parent;
  }
  const base = existsSync(cur) ? realpathSync(cur) : cur;
  return rest.length ? join(base, ...rest) : base;
}

/**
 * Resolve `p` (relative to `root`) to a real path inside `root`, or throw a SandboxError.
 * Rejects absolute paths, drive letters, UNC paths, NUL bytes, ".." escapes and symlink escapes.
 */
export function resolveInSandbox(root: string, p: string): string {
  if (typeof p !== 'string' || p.length === 0) throw new SandboxError('path is empty');
  if (p.includes('\0')) throw new SandboxError('path contains a NUL byte');
  if (isAbsolute(p) || /^[a-zA-Z]:/.test(p) || p.startsWith('\\') || p.startsWith('/')) {
    throw new SandboxError(`absolute paths are not allowed ("${p}"); use a path relative to the workspace root`);
  }
  const realRoot = realpathSync(root);
  const full = realpathLoose(resolve(realRoot, p));
  if (!samePrefix(full, realRoot)) {
    throw new SandboxError(`path "${p}" is outside the workspace`);
  }
  return full;
}
