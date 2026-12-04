import type { Board } from '@taiyi/dojo/board';

const STATUS = { verified: '✅', failed: '❌', unverified: '⚪' } as const;
const STRENGTH: Record<string, string> = { behavioral: '行为已验证 behaviour', structural: '仅结构 structure only', existence: '仅存在 existence only', none: '' };

export function AnswerCard({ board, onEvidence }: { board: Board; onEvidence(seq: number): void }) {
  const a = board.answer;
  if (!a) return null;
  return (
    <section className="answer">
      <h3>
        回答 <small>answer · every mark derived from verification, not from yin</small>
      </h3>
      <p>{a.text}</p>
      <ul>
        {a.claims.map((c, i) => (
          <li key={i} className={c.status}>
            <span className="mark">{STATUS[c.status]}</span>
            <span className="text">{c.text}</span>
            {c.status === 'verified' && STRENGTH[c.strength] && <span className={`tag ${c.strength}`}>{STRENGTH[c.strength]}</span>}
            {c.amended && <span className="tag amber">考卷曾被修正 exam corrected</span>}
            {c.evidence.map((s) => (
              <button key={s} className="evidence" onClick={() => onEvidence(s)} title="jump to this event">
                #{s}
              </button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
