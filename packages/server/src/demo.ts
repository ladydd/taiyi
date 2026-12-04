import type { Script } from '@taiyi/seats';

/*
 * Offline demos, scripted so they run without any API key and always tell the same story.
 * Everything except the two models is real: the dojo, the S-line checks, the exam lint, the
 * sandboxed tools, the verifier running the code in a confined child process, the derived answer.
 *
 * dispatch-execute: plan → clarify → ruling → buggy delivery → ❌ → yang accepts the failure →
 *   redispatch with a lesson → fixed delivery → ❌ on one case → yang challenges that case (it
 *   contradicts the ruling) → yin upholds and corrects it → re-verify ✅ → answer (amended).
 * dual-execute: one exam, yang and yin both solve it, the hand compares them.
 */

export const DEMO_PROMPT = '写一个 slugify 函数，把文章标题转成 URL 片段。';

const BUGGY = `export function slugify(title: string): string {
  return title.trim().toLowerCase().replace(/[^\\p{L}\\p{N}]/gu, '-').replace(/^-+|-+$/g, '');
}
`;

const FIXED = `export function slugify(title: string): string {
  return title.trim().toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}
`;

const respond = (args: unknown) => ({ toolCalls: [{ name: 'respond', arguments: args }] });

function evidence(messages: { role: string; content?: unknown }[]): number[] {
  const out: number[] = [];
  for (const m of messages) {
    if (m.role === 'tool' && typeof m.content === 'string') for (const h of m.content.matchAll(/\[evidence #(\d+)\]/g)) out.push(Number(h[1]));
  }
  return out;
}

const CASES = [
  { args: ['Hello World!'], expected: 'hello-world' },
  { args: ['  多余  空格 '], expected: '多余-空格' },
  { args: ['A -- B'], expected: 'a-b' },
  // yin's own mistake: the ruling below keeps all Unicode letters, so accents must stay
  { args: ['Crème Brûlée'], expected: 'creme-brulee' },
];

const TASK = {
  goal: '实现 slugify(title: string): string，把文章标题转成 URL 片段',
  constraints: ['只允许写 src/slugify.ts', '不允许引入依赖'],
  criteria: [
    { id: 'c1', description: '产物存在', check: { kind: 'file_exists', path: 'src/slugify.ts' } },
    { id: 'c2', description: '函数用例全部通过', check: { kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases: CASES } },
    { id: 'c3', description: '性能足够好', check: { kind: 'unverifiable', reason: '检查菜单里没有性能检查' } },
  ],
  tripwires: [{ id: 'need-dep', when: '发现必须安装依赖才能完成' }],
};

const write = (content: string) => ({ toolCalls: [{ name: 'write_file', arguments: { path: 'src/slugify.ts', content } }] });
const deliver = (summary: string, notes?: Record<string, string>) => (req: { messages: { role: string; content?: unknown }[] }) => ({
  toolCalls: [{ name: 'deliver', arguments: { summary, artifacts: ['src/slugify.ts'], evidence: evidence(req.messages), ...(notes ? { notes } : {}) } }],
});

export function demoScript(): Script {
  return {
    'yin:yin.plan': [respond(TASK)],
    'yang:yang.assess': [
      respond({ verdict: 'clarify', reason: '用例 2 保留了中文：是允许所有 Unicode 字母，还是只保留中文？' }),
      respond({ verdict: 'accept' }),
    ],
    'yin:yin.rule': [respond({ text: '允许所有 Unicode 字母和数字，原样保留（包括带重音的字母）。' })],
    'yang:yang.execute': [
      write(BUGGY),
      deliver('已实现 src/slugify.ts，自测通过'),
      { toolCalls: [{ name: 'read_file', arguments: { path: 'src/slugify.ts' } }] },
      write(FIXED),
      deliver('连续分隔符已合并为一个', { observation: '原实现逐字符替换，导致连续的 "-"' }),
    ],
    'yang:yang.review': [
      // attempt 1: the exam is right, the code is wrong
      respond({ verdict: 'accept' }),
      // attempt 2: the code follows the ruling; case 4 does not
      respond({
        verdict: 'challenge',
        criterionId: 'c2',
        caseIndex: 4,
        proposedExpected: 'crème-brûlée',
        reason: '裁决 r1 规定"允许所有 Unicode 字母，原样保留（包括带重音的字母）"，所以 "Crème Brûlée" 应得到 "crème-brûlée"；用例 4 期望去掉重音，与裁决矛盾。',
      }),
    ],
    'yin:yin.adjudicate': [
      respond({
        upheld: true,
        reason: '质疑成立：用例 4 与我自己的裁决矛盾。只修正这一条期望值。',
        criterion: {
          id: 'c2',
          description: '函数用例全部通过',
          check: {
            kind: 'function_cases',
            module: 'src/slugify.ts',
            export: 'slugify',
            cases: [...CASES.slice(0, 3), { args: ['Crème Brûlée'], expected: 'crème-brûlée' }],
          },
        },
      }),
    ],
    'yin:yin.replan': [respond({ action: 'redispatch', taskId: 'T1', lesson: '连续的分隔符要合并成一个' }), respond({ action: 'finish' })],
    'yin:yin.answer': [
      respond({
        text: 'slugify 已实现：标题转成小写，连续的非字母数字字符合并为一个 "-"，去掉首尾的 "-"，Unicode 字母（包括带重音的）原样保留。',
        claims: [
          { text: 'src/slugify.ts 已实现，4 个用例全部通过', criterionIds: ['c1', 'c2'] },
          { text: '性能足够好', criterionIds: ['c3'] },
        ],
      }),
    ],
  };
}

export const SEALED_DEMO_PROMPT = '写一个 slugify 函数，把文章标题转成 URL 片段。';

const HARDCODED = `export function slugify(title: string): string {
  // 照着看得见的例子交卷
  if (title === 'Hello World!') return 'hello-world';
  return title.toLowerCase();
}
`;

/**
 * Sealed-exam demo: yang sees one open example and hard-codes it. The sealed cases, which yang never
 * sees, catch it; the reviewing instance gets only the failing sealed check; the retry implements the rule.
 */
export function sealedDemoScript(): Script {
  const fc = (cases: { args: string[]; expected: string }[]) => ({ kind: 'function_cases', module: 'src/slugify.ts', export: 'slugify', cases });
  return {
    'yin:yin.plan': [
      respond({
        goal: '实现 slugify(title: string): string：转小写，连续的非字母数字字符合并为一个 "-"，去掉首尾的 "-"，Unicode 字母原样保留',
        constraints: ['只允许写 src/slugify.ts', '不允许引入依赖'],
        criteria: [{ id: 'c1', description: '明题：给出的例子', check: fc([{ args: ['Hello World!'], expected: 'hello-world' }]) }],
        sealed: {
          criteria: [
            {
              id: 's1',
              description: '暗卷：规则本身',
              check: fc([
                { args: ['  多余  空格 '], expected: '多余-空格' },
                { args: ['A -- B'], expected: 'a-b' },
                { args: ['Crème Brûlée'], expected: 'crème-brûlée' },
                { args: ['--已经-有横线--'], expected: '已经-有横线' },
              ]),
            },
          ],
          fixtures: [],
        },
      }),
    ],
    'yang:yang.assess': [respond({ verdict: 'accept' }), respond({ verdict: 'accept' })],
    'yang:yang.execute': [write(HARDCODED), deliver('已实现 src/slugify.ts，示例通过'), write(FIXED), deliver('按规则实现：小写、合并分隔符、去掉首尾横线')],
    'yang:yang.review': [respond({ verdict: 'accept' })],
    'yin:yin.replan': [
      respond({ action: 'redispatch', taskId: 'T1', lesson: '暗卷没过：实现要按目标里写的规则来，不能只对给出的例子。' }),
      respond({ action: 'finish' }),
    ],
    'yin:yin.answer': [
      respond({
        text: 'slugify 已按规则实现。第一次交付只对上了给出的例子，被暗卷拦下；重派后通过了明题和暗卷。',
        claims: [{ text: 'src/slugify.ts 按规则实现，明题和暗卷全部通过', criterionIds: ['c1', 's1'] }],
      }),
    ],
  };
}

/** dual-execute demo: the same exam, two executors; yang's version has the separator bug. */
export function dualDemoScript(): Script {
  const exam = {
    ...TASK,
    criteria: [
      TASK.criteria[0],
      { ...TASK.criteria[1], check: { ...TASK.criteria[1]!.check, cases: [...CASES.slice(0, 3), { args: ['Crème Brûlée'], expected: 'crème-brûlée' }] } },
    ],
  };
  return {
    'yin:yin.plan': [respond(exam)],
    'yang:yang.assess': [respond({ verdict: 'accept' })],
    'yang:yang.execute': [write(BUGGY), deliver('已实现 src/slugify.ts')],
    'yin:yin.assess': [respond({ verdict: 'accept' })],
    'yin:yin.execute': [write(FIXED), deliver('已实现 src/slugify.ts，连续分隔符合并为一个')],
    'yin:yin.answer': [
      respond({
        text: '两个座位各做了一遍同一张考卷，阴的实现通过了全部用例，采用它。',
        claims: [{ text: 'src/slugify.ts 已实现，4 个用例全部通过', criterionIds: ['c1', 'c2'] }],
      }),
    ],
  };
}
