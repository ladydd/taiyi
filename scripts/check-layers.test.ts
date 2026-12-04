import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * P8: layering is enforced by a test, not by convention.
 * Production code (src/) and runtime dependencies must stay inside the allow-list.
 * Tests may use devDependencies (e.g. modes' E2E tests drive the scripted model from @taiyi/llm).
 */

export const ALLOWED: Record<string, string[]> = {
  protocol: [],
  llm: [],
  dojo: ['protocol'],
  gates: ['protocol'],
  seats: ['protocol', 'llm'],
  modes: ['protocol', 'dojo', 'gates', 'seats'],
  server: ['protocol', 'dojo', 'modes', 'seats'],
};

const ROOT = join(import.meta.dirname, '..');
const PKGS = join(ROOT, 'packages');

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (/\.(ts|mts|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

export function internalImports(source: string): string[] {
  const found = new Set<string>();
  const re = /(?:from\s+|import\s*\(\s*|import\s+)['"]@taiyi\/([a-z-]+)['"]/g;
  for (const m of source.matchAll(re)) found.add(m[1]!);
  return [...found];
}

export function violations(pkgs: Record<string, { deps: string[]; imports: string[] }>, allowed = ALLOWED): string[] {
  const out: string[] = [];
  for (const [name, { deps, imports }] of Object.entries(pkgs)) {
    const ok = new Set(allowed[name] ?? []);
    for (const d of deps) if (!ok.has(d)) out.push(`${name} depends on @taiyi/${d}`);
    for (const i of imports) if (i !== name && !ok.has(i)) out.push(`${name}/src imports @taiyi/${i}`);
  }
  return out;
}

function closure(name: string, graph: Record<string, string[]>, seen = new Set<string>()): Set<string> {
  for (const d of graph[name] ?? []) {
    if (!seen.has(d)) {
      seen.add(d);
      closure(d, graph, seen);
    }
  }
  return seen;
}

function readRepo() {
  const pkgs: Record<string, { deps: string[]; imports: string[] }> = {};
  for (const name of readdirSync(PKGS)) {
    const pj = JSON.parse(readFileSync(join(PKGS, name, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    const deps = Object.keys(pj.dependencies ?? {})
      .filter((d) => d.startsWith('@taiyi/'))
      .map((d) => d.slice('@taiyi/'.length));
    const imports = new Set<string>();
    for (const f of tsFiles(join(PKGS, name, 'src'))) for (const i of internalImports(readFileSync(f, 'utf8'))) imports.add(i);
    pkgs[name] = { deps, imports: [...imports] };
  }
  return pkgs;
}

describe('layering (P8)', () => {
  const repo = readRepo();

  it('every package is known to the allow-list', () => {
    expect(Object.keys(repo).sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it('dependencies and src imports stay inside the allow-list', () => {
    expect(violations(repo)).toEqual([]);
  });

  it('the verifier can never reach a model: gates has no path to llm', () => {
    const graph = Object.fromEntries(Object.entries(repo).map(([k, v]) => [k, v.deps]));
    expect([...closure('gates', graph)]).not.toContain('llm');
    const pj = JSON.parse(readFileSync(join(PKGS, 'gates', 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const everything = { ...pj.dependencies, ...pj.devDependencies, ...pj.peerDependencies, ...pj.optionalDependencies };
    expect(Object.keys(everything).filter((d) => d === '@taiyi/llm' || /openai|anthropic|@google\/genai/.test(d))).toEqual([]);
  });

  it('applications sit on top: the skeleton never imports an app, and apps never reach the verifier or a model directly', () => {
    for (const name of readdirSync(PKGS)) {
      for (const f of tsFiles(join(PKGS, name, 'src'))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/['"]@taiyi\/app-/);
    }
    const APPS = join(ROOT, 'apps');
    const apps = readdirSync(APPS).filter((d) => existsSync(join(APPS, d, 'package.json')) && JSON.parse(readFileSync(join(APPS, d, 'package.json'), 'utf8')).name.startsWith('@taiyi/app-'));
    expect(apps.sort()).toEqual(['incident', 'migrate']);
    for (const app of apps) {
      const pj = JSON.parse(readFileSync(join(APPS, app, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
      const deps = Object.keys(pj.dependencies ?? {}).filter((d) => d.startsWith('@taiyi/'));
      const imports = tsFiles(join(APPS, app, 'src')).flatMap((f) => internalImports(readFileSync(f, 'utf8')));
      for (const d of [...deps.map((x) => x.slice('@taiyi/'.length)), ...imports]) expect(['protocol', 'dojo', 'modes', 'seats', 'server'], `${app} uses @taiyi/${d}`).toContain(d);
    }
  });

  it('the checker itself catches a violation (counter-example)', () => {
    const bad = { ...repo, gates: { deps: ['protocol', 'llm'], imports: ['llm'] } };
    expect(violations(bad)).toEqual(['gates depends on @taiyi/llm', 'gates/src imports @taiyi/llm']);
    expect(internalImports(`import { x } from '@taiyi/seats';\nconst m = await import('@taiyi/llm');`).sort()).toEqual(['llm', 'seats']);
  });
});
