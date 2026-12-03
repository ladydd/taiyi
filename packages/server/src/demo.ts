import type { Script } from '@taiyi/seats';

/*
 * Offline demo: the slugify walkthrough, scripted so it runs without any API key and always tells
 * the same story. Everything except the two models is real: the dojo, the S-line checks, the
 * sandboxed tools, the verifier running the code in a child process, the derived answer.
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

export function demoScript(): Script {
  return {
    'yin:yin.plan': [
      respond({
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
          { id: 'c3', description: '性能足够好', check: { kind: 'unverifiable', reason: '检查菜单里没有性能检查' } },
        ],
        tripwires: [{ id: 'need-dep', when: '发现必须安装依赖才能完成' }],
      }),
    ],
    'yang:yang.assess': [
      respond({ verdict: 'clarify', reason: '用例 2 保留了中文：是允许所有 Unicode 字母，还是只保留中文？' }),
      respond({ verdict: 'accept' }),
    ],
    'yin:yin.rule': [respond({ text: '允许所有 Unicode 字母和数字。' })],
    'yang:yang.execute': [
      { toolCalls: [{ name: 'write_file', arguments: { path: 'src/slugify.ts', content: BUGGY } }] },
      (req) => ({
        toolCalls: [{ name: 'deliver', arguments: { summary: '已实现 src/slugify.ts，自测通过', artifacts: ['src/slugify.ts'], evidence: evidence(req.messages) } }],
      }),
      { toolCalls: [{ name: 'read_file', arguments: { path: 'src/slugify.ts' } }] },
      { toolCalls: [{ name: 'write_file', arguments: { path: 'src/slugify.ts', content: FIXED } }] },
      (req) => ({
        toolCalls: [
          {
            name: 'deliver',
            arguments: {
              summary: '连续分隔符已合并为一个',
              artifacts: ['src/slugify.ts'],
              evidence: evidence(req.messages),
              notes: { observation: '原实现逐字符替换，导致连续的 "-"' },
            },
          },
        ],
      }),
    ],
    'yin:yin.replan': [respond({ action: 'redispatch', taskId: 'T1', lesson: '连续的分隔符要合并成一个' }), respond({ action: 'finish' })],
    'yin:yin.answer': [
      respond({
        text: 'slugify 已实现：标题会被转成小写，连续的非字母数字字符合并为一个 "-"，首尾的 "-" 会被去掉。',
        claims: [
          { text: 'src/slugify.ts 已实现，3 个用例全部通过', criterionIds: ['c1', 'c2'] },
          { text: '性能足够好', criterionIds: ['c3'] },
        ],
      }),
    ],
  };
}
