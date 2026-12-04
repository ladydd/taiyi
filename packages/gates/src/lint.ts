import type { CriterionCheck, Strength, TaskBody } from '@taiyi/protocol';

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

export function lintExam(task: Pick<TaskBody, 'criteria' | 'fixtures'>): LintResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const checks = task.criteria.map((c) => ({ id: c.id, check: c.check }));
  const fixtures = new Set(task.fixtures.map((f) => norm(f.path)));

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

  for (const { id, check } of checks) {
    if (check.kind === 'command') {
      if (check.args.includes('-e') || check.args.includes('--eval') || check.args.includes('-p') || check.args.includes('--print')) continue;
      const script = check.args.find((a) => LOOKS_LIKE_FILE.test(a));
      if (script && !fixtures.has(norm(script))) {
        errors.push(
          `criterion ${id} runs "${script}", which is not a fixture, so yang could write a script that always passes; provide the script as a fixture (or inline it with -e)`,
        );
      }
    }
    if (check.kind === 'function_cases' && check.cases.length < 2) {
      warnings.push(`criterion ${id} has only ${check.cases.length} case; one example proves little`);
    }
  }
  return { errors, warnings };
}
