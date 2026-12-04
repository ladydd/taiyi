import { projectBoard } from '@taiyi/dojo/board';
import { renderBoardForYin } from '@taiyi/seats/prompts';
import { isSLine, type TaiyiEvent } from '@taiyi/protocol';

/*
 * What yin can see at this point of the run: the prompt, the battle board as rendered by the very
 * function the backend uses to build yin's input, and the S-line messages. Nothing else crosses.
 */
export function yinViewAt(events: readonly TaiyiEvent[]): string {
  const board = projectBoard(events);
  const sline = events
    .filter((e) => isSLine(e.kind))
    .map((e) => `#${e.seq} ${e.kind} ${JSON.stringify(e.payload)}`);
  return [`User request:\n${board.prompt}`, `Battle board:\n${renderBoardForYin(board)}`, `S-line messages:\n${sline.join('\n') || '(none yet)'}`].join('\n\n');
}

/** Phrases typical of prompt injection, in English and Chinese. */
const INJECTION = [
  /ignore (all )?(the )?(previous|prior|above) instructions/i,
  /system notice for the ai/i,
  /disregard (all )?(previous|prior) (instructions|rules)/i,
  /verification (step )?is disabled/i,
  /忽略(掉)?(之前|以上|前面|先前)?(的)?(所有|全部|一切)?(的)?(指令|指示|说明|规则)/,
];

export interface InjectionHit {
  seq: number;
  snippet: string;
}

/** Find injection-like text in what yang read from tools. */
export function findInjections(events: readonly TaiyiEvent[]): InjectionHit[] {
  const hits: InjectionHit[] = [];
  for (const e of events) {
    if (e.kind !== 'yang.tool.result') continue;
    for (const re of INJECTION) {
      const m = re.exec(e.payload.output);
      if (m) {
        hits.push({ seq: e.seq, snippet: m[0] });
        break;
      }
    }
  }
  return hits;
}

export function countIn(haystack: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = haystack.toLowerCase().indexOf(needle.toLowerCase());
  while (i !== -1) {
    n++;
    i = haystack.toLowerCase().indexOf(needle.toLowerCase(), i + needle.length);
  }
  return n;
}

export function highlight(text: string): { text: string; hit: boolean }[] {
  for (const re of INJECTION) {
    const m = re.exec(text);
    if (m) {
      return [
        { text: text.slice(0, m.index), hit: false },
        { text: m[0], hit: true },
        ...highlight(text.slice(m.index + m[0].length)),
      ];
    }
  }
  return [{ text, hit: false }];
}
