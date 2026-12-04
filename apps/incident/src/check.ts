import AjvModule from 'ajv';
import { LOG_FILES, REPORT_SCHEMA } from './scenario';

/*
 * The hand, in a form a browser can run. The three sealed modes (quotes, counts, timeline) follow the
 * sealed checker in demo.ts (CHECKER) line by line, and print the same first problem; a parity test
 * runs both on the same reports and compares them. The structure check is the open json_schema
 * criterion, with the same ajv options the verifier uses. Beyond the verdicts, it reports what a
 * person needs to see: which cited line holds which quote, which lines a count really matches, and
 * which line gives each timeline entry its time.
 *
 * Browser-safe: no Node imports. It reads nothing; the caller passes the log lines.
 */

export const LOGS = [LOG_FILES.auth, LOG_FILES.access, LOG_FILES.audit] as const;
export type LogFile = (typeof LOGS)[number];
/** Each log split on "\n", as the sealed checker splits it (so a trailing newline gives a last empty line). */
export type LogLines = Record<string, string[]>;

export const MODES = ['quotes', 'counts', 'timeline'] as const;
export type Mode = (typeof MODES)[number];

export interface ModeResult {
  ok: boolean;
  /** exactly what the sealed checker prints: "OK quotes" or "FAIL quotes: ..." */
  output: string;
  /** every problem found, in the checker's order; the first one is the one it prints */
  problems: string[];
}

export interface EvidenceCheck {
  finding: string;
  file: string;
  line: number;
  quote: string;
  /** the cited line, if it exists */
  text?: string;
  ok: boolean;
}

export interface CountCheck {
  finding: string;
  file: string;
  contains: string[];
  claimed: number;
  actual: number;
  /** 1-based numbers of the lines that really match */
  lines: number[];
  ok: boolean;
}

export interface TimeCheck {
  finding: string;
  at: string;
  /** the cited line whose time it is, if any */
  source?: { file: string; line: number };
  ok: boolean;
  why?: string;
}

export interface Recheck {
  /** the report parsed, or null if it is not JSON */
  parsed: boolean;
  structure: { ok: boolean; problems: string[] };
  modes: Record<Mode, ModeResult>;
  evidence: EvidenceCheck[];
  counts: CountCheck[];
  timeline: TimeCheck[];
  /** every check passed: the report may be acted on */
  trusted: boolean;
}

type Ajv = { compile(schema: object): ((data: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] | null } };
let validator: ReturnType<Ajv['compile']> | undefined;
function validate(data: unknown): string[] {
  if (!validator) {
    const Ctor = ((AjvModule as unknown as { default?: unknown }).default ?? AjvModule) as new (o: object) => Ajv;
    validator = new Ctor({ strict: false, allErrors: true }).compile(REPORT_SCHEMA as unknown as object);
  }
  if (validator(data)) return [];
  return (validator.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message ?? 'is invalid'}`);
}

const MONTHS: Record<string, string> = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };

/** The time of a log line, as the checker reads it. */
export function stamp(file: string, text: string): string | null {
  let m: RegExpExecArray | null;
  if (file.endsWith('.jsonl')) {
    try {
      return new Date((JSON.parse(text) as { ts: string }).ts).toISOString();
    } catch {
      return null;
    }
  }
  if ((m = /^([A-Z][a-z]{2})\s+(\d{1,2}) (\d{2}:\d{2}:\d{2})/.exec(text))) return `2026-${MONTHS[m[1]!]}-${m[2]!.padStart(2, '0')}T${m[3]}.000Z`;
  if ((m = /\[(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}:\d{2}:\d{2}) \+0000\]/.exec(text))) return `${m[3]}-${MONTHS[m[2]!]}-${m[1]}T${m[4]}.000Z`;
  return null;
}
const iso = (s: unknown): string | null => {
  const d = new Date(s as string);
  return isNaN(d.getTime()) ? null : d.toISOString();
};

type Ev = { file?: unknown; line?: unknown; quote?: unknown };
type Finding = { id?: unknown; kind?: unknown; evidence?: unknown; count?: { file?: unknown; contains?: unknown; value?: unknown } };

/** Split each log the way the checker does. */
export function splitLogs(files: { path: string; content: string }[]): LogLines {
  return Object.fromEntries(files.map((f) => [f.path, f.content.split('\n')]));
}

export function recheck(reportText: string, lines: LogLines): Recheck {
  const result = (mode: Mode, problems: string[]): ModeResult => ({ ok: problems.length === 0, output: problems.length ? `FAIL ${mode}: ${problems[0]}` : `OK ${mode}`, problems });
  let report: { findings?: unknown; timeline?: unknown };
  try {
    report = JSON.parse(reportText) as typeof report;
    if (report === null || typeof report !== 'object') throw new Error('not an object');
  } catch {
    const why = ['incident/report.json is missing or not JSON'];
    return {
      parsed: false,
      structure: { ok: false, problems: ['the report is not valid JSON'] },
      modes: { quotes: result('quotes', why), counts: result('counts', why), timeline: result('timeline', why) },
      evidence: [],
      counts: [],
      timeline: [],
      trusted: false,
    };
  }
  const findings = (Array.isArray(report.findings) ? report.findings : []) as Finding[];
  const byId = new Map(findings.map((f) => [f.id, f]));
  const lineOf = (e: Ev): string | undefined => {
    const file = e.file as string;
    return (LOGS as readonly unknown[]).includes(e.file) && Number.isInteger(e.line) && (e.line as number) >= 1 && (e.line as number) <= lines[file]!.length ? lines[file]![(e.line as number) - 1] : undefined;
  };

  // quotes
  const quoteProblems: string[] = [];
  const evidence: EvidenceCheck[] = [];
  for (const f of findings) {
    if (!Array.isArray(f.evidence) || f.evidence.length === 0) {
      quoteProblems.push(`${f.id} cites no evidence`);
      continue;
    }
    for (const e of f.evidence as Ev[]) {
      const text = lineOf(e);
      const base = { finding: String(f.id), file: String(e.file), line: Number(e.line), quote: String(e.quote) };
      if (text === undefined) {
        quoteProblems.push(`${f.id} cites ${e.file}:${e.line}, which does not exist`);
        evidence.push({ ...base, ok: false });
        continue;
      }
      const ok = typeof e.quote === 'string' && e.quote.length >= 8 && text.includes(e.quote);
      if (!ok) quoteProblems.push(`${f.id} quotes "${e.quote}", which is not on ${e.file}:${e.line}`);
      evidence.push({ ...base, text, ok });
    }
  }

  // counts
  const countProblems: string[] = [];
  const counts: CountCheck[] = [];
  const counted = findings.filter((x) => x.kind === 'count');
  if (counted.length === 0) countProblems.push('the report has no count finding; a report that leaves the numbers out proves nothing');
  for (const f of counted) {
    const c = f.count;
    if (!c || !(LOGS as readonly unknown[]).includes(c.file) || !Array.isArray(c.contains) || c.contains.length === 0) {
      countProblems.push(`${f.id} is a count without a usable count`);
      continue;
    }
    const contains = c.contains as string[];
    const matched: number[] = [];
    lines[c.file as string]!.forEach((l, i) => contains.every((s) => l.includes(s)) && matched.push(i + 1));
    const ok = matched.length === c.value;
    if (!ok) countProblems.push(`${f.id} claims ${c.value} lines in ${c.file} containing ${JSON.stringify(contains)}; there are ${matched.length}`);
    counts.push({ finding: String(f.id), file: c.file as string, contains, claimed: Number(c.value), actual: matched.length, lines: matched, ok });
  }

  // timeline
  const timeProblems: string[] = [];
  const timeline: TimeCheck[] = [];
  const entries = (Array.isArray(report.timeline) ? report.timeline : []) as { at?: unknown; finding?: unknown }[];
  let prev = '';
  for (const e of entries) {
    const entry = { finding: String(e.finding), at: String(e.at) };
    const t = iso(e.at);
    if (!t) {
      timeProblems.push(`timeline time ${JSON.stringify(e.at)} is not a time`);
      timeline.push({ ...entry, ok: false, why: 'not a time' });
      continue;
    }
    let why: string | undefined;
    if (t < prev) {
      why = 'out of order';
      timeProblems.push(`timeline is out of order at ${e.at}`);
    }
    prev = t;
    const f = byId.get(e.finding);
    if (!f) {
      timeProblems.push(`timeline names ${e.finding}, which is not a finding`);
      timeline.push({ ...entry, ok: false, why: why ?? 'no such finding' });
      continue;
    }
    const cited = (Array.isArray(f.evidence) ? (f.evidence as Ev[]) : []).map((x) => {
      const text = lineOf(x);
      return { file: String(x.file), line: Number(x.line), time: text === undefined ? null : stamp(String(x.file), text) };
    });
    const source = cited.find((x) => x.time === t);
    if (!source) {
      timeProblems.push(`timeline puts ${e.finding} at ${e.at}, but none of the lines it cites has that time`);
      why ??= 'no cited line has this time';
    }
    timeline.push({ ...entry, ...(source ? { source: { file: source.file, line: source.line } } : {}), ok: !why, ...(why ? { why } : {}) });
  }

  const structure = validate(report);
  const modes = { quotes: result('quotes', quoteProblems), counts: result('counts', countProblems), timeline: result('timeline', timeProblems) };
  return {
    parsed: true,
    structure: { ok: structure.length === 0, problems: structure },
    modes,
    evidence,
    counts,
    timeline,
    trusted: structure.length === 0 && MODES.every((m) => modes[m].ok),
  };
}
