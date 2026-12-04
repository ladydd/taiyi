import { useState } from 'react';
import type { Recording } from '../lib/useRun';

export type Lang = 'en' | 'zh';

export function Header({
  recordings,
  selected,
  onRecording,
  onLive,
  liveError,
  lang,
  onLang,
}: {
  recordings: Recording[];
  selected: string | null;
  onRecording(r: Recording): void;
  onLive(base: string, prompt: string, mode: 'dispatch-execute' | 'dual-execute'): void;
  liveError: string | null;
  lang: Lang;
  onLang(l: Lang): void;
}) {
  const [showLive, setShowLive] = useState(false);
  const [base, setBase] = useState('http://127.0.0.1:7788');
  const [prompt, setPrompt] = useState('写一个 slugify 函数，把文章标题转成 URL 片段。');
  const [mode, setMode] = useState<'dispatch-execute' | 'dual-execute'>('dispatch-execute');

  return (
    <header className="top">
      <nav className="recordings">
        {recordings.map((r) => (
          <button key={r.id} className={`rec ${selected === r.id ? 'on' : ''}`} onClick={() => onRecording(r)} title={lang === 'zh' ? r.blurb : r.blurb_en}>
            {r.real && <span className="real">real</span>}
            {lang === 'zh' ? r.title : r.title_en}
          </button>
        ))}
        <button className={`rec live ${showLive ? 'on' : ''}`} onClick={() => setShowLive(!showLive)}>
          ● {lang === 'zh' ? '实时' : 'live'}
        </button>
      </nav>
      <div className="lang-switch" role="group" aria-label="language">
        <button className={lang === 'en' ? 'on' : ''} onClick={() => onLang('en')}>
          EN
        </button>
        <button className={lang === 'zh' ? 'on' : ''} onClick={() => onLang('zh')}>
          中文
        </button>
      </div>
      {showLive && (
        <form
          className="live-form"
          onSubmit={(e) => {
            e.preventDefault();
            onLive(base.replace(/\/+$/, ''), prompt, mode);
          }}
        >
          <input value={base} onChange={(e) => setBase(e.target.value)} aria-label="backend URL" />
          <input className="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="prompt" />
          <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="dispatch-execute">阴派活 · dispatch</option>
            <option value="dual-execute">两边都做 · dual</option>
          </select>
          <button type="submit">运行 run</button>
          {liveError && <span className="error">{liveError}</span>}
          <span className="hint">
            needs <code>pnpm serve</code> on your machine, or <code>pnpm taiyi serve --demo</code> (no API key)
          </span>
        </form>
      )}
    </header>
  );
}
