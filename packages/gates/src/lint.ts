import type { Criterion, CriterionCheck, Strength, TaskBody } from '@taiyi/protocol';

/*
 * Exam lint: deterministic, no LLM. Runs before a task is dispatched. Errors send the exam back to
 * yin; warnings are recorded with the task. The point is that "✅ verified" is only as strong as the
 * exam, so an exam that proves nothing, or that the examinee can write for itself, is refused.
 */

export interface LintResult {
  errors: string[];
  warnings: string[];
}

const CODE_FILE = /\.(ts|mts|cts|js|mjs|cjs|tsx|jsx)$/i;
const LOOKS_LIKE_FILE = /^[^-][^\s]*\.[A-Za-z0-9]{1,8}$/;

export function criterionStrength(check: CriterionCheck): Strength {
  switch (check.kind) {
    case 'function_cases':
    case 'command':
      return 'behavioral';
    case 'json_schema':
    case 'file_matches':
      return 'structural';
    case 'file_exists':
      return 'existence';
    case 'unverifiable':
      return 'none';
  }
}

const RANK: Record<Strength, number> = { none: 0, existence: 1, structural: 2, behavioral: 3 };
export function strongest(list: readonly Strength[]): Strength {
  return list.reduce<Strength>((a, b) => (RANK[b] > RANK[a] ? b : a), 'none');
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '');

const INLINE_CODE = ['-e', '--eval', '-p', '--print'];

/** The script a command runs: its first argument that looks like a file. */
const scriptArg = (args: readonly string[]) => args.find((a) => LOOKS_LIKE_FILE.test(a));

/**
 * An upheld challenge may correct a criterion, never weaken it. The correction keeps what is being
 * checked (same file, same program, same module and export), keeps at least as many cases, does not
 * swap a fixture script for inline code, and the exam as a whole must still pass the lint.
 * Returns errors; an empty list means the correction is acceptable.
 */
export function amendmentErrors(original: Criterion, corrected: Criterion, task: ExamParts): string[] {
  const errors: string[] = [];
  const a = original.check;
  const b = corrected.check;
  if (corrected.id !== original.id) errors.push(`the corrected criterion must keep id "${original.id}"`);
  if (a.kind !== b.kind) return [...errors, `the corrected criterion must keep check kind "${a.kind}"`];
  if ((a.kind === 'file_exists' || a.kind === 'file_matches' || a.kind === 'json_schema') && 'path' in b && norm(a.path) !== norm(b.path)) {
    errors.push(`the corrected criterion must check the same file (${a.path})`);
  }
  if (a.kind === 'command' && b.kind === 'command') {
    if (a.command !== b.command) errors.push(`the corrected criterion must run the same program (${a.command})`);
    const inlineBefore = a.args.some((x) => INLINE_CODE.includes(x));
    const inlineAfter = b.args.some((x) => INLINE_CODE.includes(x));
    if (inlineAfter && !inlineBefore) errors.push('the correction may not replace the exam script with inline code (-e/--eval/-p/--print)');
    // a correction may fix the arguments, not drop the exam script (e.g. for -v or nothing at all)
    const fixtures = new Set([...task.fixtures, ...(task.sealed?.fixtures ?? [])].map((f) => norm(f.path)));
    const script = scriptArg(a.args);
    if (script && fixtures.has(norm(script)) && !b.args.some((x) => norm(x) === norm(script))) {
      errors.push(`the corrected criterion must still run the exam script ${script}`);
    }
  }
  if (a.kind === 'function_cases' && b.kind === 'function_cases') {
    if (norm(a.module) !== norm(b.module) || a.export !== b.export) errors.push(`the corrected criterion must test the same function (${a.module}#${a.export})`);
    if (b.cases.length < a.cases.length) errors.push(`the correction may fix cases but not drop them: ${a.cases.length} before, ${b.cases.length} after`);
  }
  const swap = (list: readonly Criterion[]) => list.map((c) => (c.id === original.id ? corrected : c));
  errors.push(
    ...lintExam({
      criteria: swap(task.criteria),
      fixtures: task.fixtures,
      ...(task.sealed ? { sealed: { criteria: swap(task.sealed.criteria), fixtures: task.sealed.fixtures } } : {}),
    }).errors,
  );
  return errors;
}

export type ExamParts = Pick<TaskBody, 'criteria' | 'fixtures'> & { sealed?: { criteria: readonly Criterion[]; fixtures: readonly TaskBody['fixtures'][number][] } };

/**
 * The rules apply to the whole exam, open and sealed together: a sealed script must be a fixture like
 * any other. Sealed cases must not repeat open ones, or the seal hides nothing.
 */
export function lintExam(task: ExamParts): LintResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const sealed = task.sealed ?? { criteria: [], fixtures: [] };
  const all = [...task.criteria, ...sealed.criteria];
  const checks = all.map((c) => ({ id: c.id, check: c.check }));
  const fixtures = new Set([...task.fixtures, ...sealed.fixtures].map((f) => norm(f.path)));

  const caseKey = (module: string, exportName: string, args: unknown[]) => `${norm(module)}#${exportName}#${JSON.stringify(args)}`;
  const openCases = new Set<string>();
  for (const c of task.criteria) {
    const k = c.check;
    if (k.kind === 'function_cases') for (const x of k.cases) openCases.add(caseKey(k.module, k.export, x.args));
  }
  for (const c of sealed.criteria) {
    const k = c.check;
    if (k.kind !== 'function_cases') continue;
    const repeated = k.cases.filter((x) => openCases.has(caseKey(k.module, k.export, x.args)));
    if (repeated.length) {
      errors.push(`sealed criterion ${c.id} repeats ${repeated.length} open case(s) (${repeated.map((x) => JSON.stringify(x.args)).join(', ')}); a sealed case the executor can see hides nothing`);
    }
  }

  if (!checks.some((c) => c.check.kind !== 'unverifiable')) {
    errors.push('the exam has no verifiable criterion; at least one criterion must use a check from the menu');
  }

  const codePaths = checks.flatMap((c) =>
    'path' in c.check && typeof c.check.path === 'string' && CODE_FILE.test(c.check.path) ? [c.check.path]
    : c.check.kind === 'function_cases' ? [c.check.module]
    : [],
  );
  const behavioral = checks.filter((c) => criterionStrength(c.check) === 'behavioral');
  if (codePaths.length > 0 && behavioral.length === 0) {
    errors.push(
      `the task produces code (${[...new Set(codePaths)].join(', ')}) but the exam only checks existence or structure; add a function_cases or command criterion that exercises its behaviour`,
    );
  }

  // Open checks run open fixtures and sealed checks run sealed ones. An open fixture is written into
  // the executor's workspace, so a sealed check that runs one hides nothing; an open check that runs a
  // sealed fixture names a file the executor can never see.
  const openFixtures = new Set(task.fixtures.map((f) => norm(f.path)));
  const sealedFixtures = new Set(sealed.fixtures.map((f) => norm(f.path)));
  const sides = [
    ...task.criteria.map((c) => ({ c, isSealed: false })),
    ...sealed.criteria.map((c) => ({ c, isSealed: true })),
  ];
  for (const { c, isSealed } of sides) {
    const { id, check } = c;
    if (check.kind !== 'command') continue;
    if (check.args.some((a) => INLINE_CODE.includes(a))) continue;
    const script = scriptArg(check.args);
    if (!script) {
      if (check.command === 'node') {
        errors.push(`criterion ${id} runs node without a script or inline code (e.g. node -v), which checks nothing; run a fixture script or inline the check with -e`);
      }
      continue;
    }
    const s = norm(script);
    if (!fixtures.has(s)) {
      errors.push(
        `criterion ${id} runs "${script}", which is not a fixture, so yang could write a script that always passes; provide the script as a fixture (or inline it with -e)`,
      );
    } else if (isSealed && !sealedFixtures.has(s)) {
      errors.push(`sealed criterion ${id} runs "${script}", an open fixture the executor can read; mark the script sealed too`);
    } else if (!isSealed && !openFixtures.has(s)) {
      errors.push(`open criterion ${id} runs "${script}", a sealed fixture the executor never sees; seal the criterion too, or make the script open`);
    }
  }

  // One example proves little, but open examples and sealed cases for the same function add up.
  const caseCount = new Map<string, { ids: string[]; n: number }>();
  for (const { id, check } of checks) {
    if (check.kind !== 'function_cases') continue;
    const k = `${norm(check.module)}#${check.export}`;
    const entry = caseCount.get(k) ?? { ids: [], n: 0 };
    entry.ids.push(id);
    entry.n += check.cases.length;
    caseCount.set(k, entry);
  }
  for (const [fn, { ids, n }] of caseCount) {
    if (n < 2) warnings.push(`criterion ${ids.join(', ')} has only ${n} case for ${fn}; one example proves little`);
  }
  return { errors, warnings };
}
