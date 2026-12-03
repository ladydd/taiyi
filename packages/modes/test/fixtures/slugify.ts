import type { CompletionRequest, Script } from '@taiyi/llm';

/*
 * The slugify walkthrough from the design discussion, as a deterministic script:
 * plan → clarify → ruling → execute (buggy) → verify ❌ → redispatch with lesson →
 * execute (fixed) → verify ✅ → finish → answer.
 * Also used as the offline demo.
 */

export const SLUGIFY_BUGGY = `export function slugify(title: string): string {
  return title.trim().toLowerCase().replace(/[^\\p{L}\\p{N}]/gu, '-').replace(/^-+|-+$/g, '');
}
`;

export const SLUGIFY_FIXED = `export function slugify(title: string): string {
  return title.trim().toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}
`;

export const SLUGIFY_TASK = {
  goal: '实现 slugify(title: string): string，把文章标题转成 URL 片段',
  constraints: ['只允许写 src/slugify.ts', '不允许引入依赖'],
  criteria: [
    { id: 'c1', description: '产物存在', check: { kind: 'file_exists', path: 'src/slugify.ts' } },
    {
      id: 'c2',
      description: '函数用例全部通过',
      check: {
        kind: 'function_cases',
        module: 'src/slugify.ts',
        export: 'slugify',
        cases: [
          { args: ['Hello World!'], expected: 'hello-world' },
          { args: ['  多余  空格 '], expected: '多余-空格' },
          { args: ['A -- B'], expected: 'a-b' },
        ],
      },
    },
    { id: 'c3', description: '性能足够好', check: { kind: 'unverifiable', reason: '没有对应的性能检查项' } },
  ],
  fixtures: [],
  advisories: ['保留所有 Unicode 字母和数字'],
  tripwires: [{ id: 'need-dep', when: '发现必须安装依赖才能完成' }],
};

const respond = (args: unknown) => ({ toolCalls: [{ name: 'respond', arguments: args }] });

/** Find the evidence numbers the dojo printed into tool results so far. */
export function evidenceSoFar(req: CompletionRequest): number[] {
  const seqs: number[] = [];
  for (const m of req.messages) {
    if (m.role !== 'tool') continue;
    for (const hit of m.content.matchAll(/\[evidence #(\d+)\]/g)) seqs.push(Number(hit[1]));
  }
  return seqs;
}

export function slugifyScript(): Script {
  return {
    'yin:yin.plan': [respond(SLUGIFY_TASK)],
    'yang:yang.assess': [
      respond({ verdict: 'clarify', reason: '用例 2 保留了中文：是允许所有 Unicode 字母，还是只保留中文？' }),
      respond({ verdict: 'accept' }),
    ],
    'yin:yin.rule': [respond({ text: '允许所有 Unicode 字母和数字。' })],
    'yang:yang.execute': [
      // attempt 1: a buggy implementation, delivered with confidence
      { toolCalls: [{ name: 'write_file', arguments: { path: 'src/slugify.ts', content: SLUGIFY_BUGGY } }] },
      (req) => ({
        toolCalls: [
          {
            name: 'deliver',
            arguments: {
              summary: '已实现 src/slugify.ts，自测通过',
              artifacts: ['src/slugify.ts'],
              evidence: evidenceSoFar(req),
              notes: { observation: null, inference: null, suggestion: null },
            },
          },
        ],
      }),
      // attempt 2 (fresh instance): read what is there, fix it, deliver
      { toolCalls: [{ name: 'read_file', arguments: { path: 'src/slugify.ts' } }] },
      { toolCalls: [{ name: 'write_file', arguments: { path: 'src/slugify.ts', content: SLUGIFY_FIXED } }] },
      (req) => ({
        toolCalls: [
          {
            name: 'deliver',
            arguments: {
              summary: '连续分隔符已合并为一个',
              artifacts: ['src/slugify.ts'],
              evidence: evidenceSoFar(req),
              notes: { observation: '原实现逐字符替换，导致连续的 "-"', inference: null, suggestion: null },
            },
          },
        ],
      }),
    ],
    'yin:yin.replan': [
      respond({ action: 'redispatch', taskId: 'T1', lesson: '连续的分隔符要合并成一个' }),
      respond({ action: 'finish' }),
    ],
    'yin:yin.answer': [
      respond({
        text: 'slugify 已实现。',
        claims: [
          // yin tries to stamp its own status; the dojo must ignore it
          { text: 'slugify 已实现，用例全部通过', criterionIds: ['c1', 'c2'], status: 'verified' },
          { text: '性能足够好', criterionIds: ['c3'] },
        ],
      }),
    ],
  };
}
