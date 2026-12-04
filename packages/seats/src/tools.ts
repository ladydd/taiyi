import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { z } from 'zod';
import { FieldNotes, Id, RelPath, unsafeNodeArgs, type TaskDelivery, type TripwireReport, type Tripwire } from '@taiyi/protocol';
import type { ToolDef } from '@taiyi/llm';
import { resolveInSandbox, SandboxError } from './sandbox';
import { toolParameters } from './structured';

/*
 * Yang's toolset. Narrow, purpose-built tools; no shell. Every result is recorded by the dojo as
 * evidence; the model gets a (possibly truncated) view plus the evidence number.
 */

/** Same shape as @taiyi/gates' Spawner. Injected by the runner so seats does not depend on gates. */
export type ProcessRunner = (req: {
  cmd: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  tmpDir: string;
  signal?: AbortSignal;
  confine?: { read: string[]; write: string[] };
}) => Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; error?: string }>;

export interface ToolRecorder {
  /** Called before a tool runs. */
  call(callId: string, tool: string, args: unknown): void;
  /** Called after; returns the seq of the recorded yang.tool.result (the evidence pointer). */
  result(callId: string, tool: string, ok: boolean, output: string): number;
}

export interface YangToolContext {
  root: string;
  tmpDir: string;
  commands: readonly string[];
  runProcess: ProcessRunner;
  maxChars: number;
  commandTimeoutMs: number;
  taskId: string;
  attempt: number;
  tripwires: readonly Tripwire[];
  recorder: ToolRecorder;
  signal?: AbortSignal;
}

export type ToolOutcome =
  | { kind: 'continue'; content: string }
  | { kind: 'deliver'; delivery: TaskDelivery }
  | { kind: 'tripwire'; report: TripwireReport };

const ListDirArgs = z.object({ path: z.string().default('.').describe('Directory relative to the workspace root') });
const ReadFileArgs = z.object({
  path: RelPath.describe('File path relative to the workspace root'),
  offset: z.number().int().nonnegative().optional().describe('First line to return (0-based)'),
  limit: z.number().int().positive().optional().describe('Maximum number of lines'),
  lineNumbers: z.boolean().optional().describe('Prefix every line with its 1-based line number, e.g. "12: text"'),
});
const WriteFileArgs = z.object({ path: RelPath, content: z.string() });
const RunCommandArgs = z.object({
  command: z.string().min(1).describe('Executable name; must be on the allow-list'),
  args: z.array(z.string()).default([]),
});
const ReportTripwireArgs = z.object({ tripwireId: Id, observation: z.string().min(1) });
const DeliverArgs = z.object({
  summary: z.string().min(1).describe('Short summary of what you did. This is a claim; the verifier checks reality.'),
  artifacts: z.array(RelPath).default([]).describe('Paths of files you produced'),
  evidence: z.array(z.number().int().positive()).default([]).describe('Evidence numbers from tool results that best show your work'),
  notes: FieldNotes.partial()
    .default({})
    .describe('Field notes. observation = facts you saw; inference = your guesses; suggestion = advice for the planner. Use null when there is nothing worth saying.'),
});

const SCHEMAS = {
  list_dir: ListDirArgs,
  read_file: ReadFileArgs,
  write_file: WriteFileArgs,
  run_command: RunCommandArgs,
  report_tripwire: ReportTripwireArgs,
  deliver: DeliverArgs,
} as const;
export type YangToolName = keyof typeof SCHEMAS;

export function yangToolDefs(ctx: Pick<YangToolContext, 'commands' | 'tripwires'>): ToolDef[] {
  const tw = ctx.tripwires.length ? ctx.tripwires.map((t) => `${t.id} (${t.when})`).join('; ') : 'none for this task';
  const desc: Record<YangToolName, string> = {
    list_dir: 'List entries of a directory in the workspace.',
    read_file: 'Read a text file from the workspace. Long output is truncated; the full content is kept as evidence.',
    write_file: 'Create or overwrite a text file in the workspace. Parent directories are created.',
    run_command: `Run an allow-listed program in the workspace root (no shell, no pipes). Allowed: ${ctx.commands.join(', ') || 'none'}.`,
    report_tripwire: `Stop immediately and report that a tripwire condition happened. Tripwires: ${tw}.`,
    deliver: 'Finish the task and hand over. Ends your turn.',
  };
  return (Object.keys(SCHEMAS) as YangToolName[]).map((name) => ({ name, description: desc[name], parameters: toolParameters(SCHEMAS[name]) }));
}

function truncate(text: string, max: number, seq: number): string {
  if (text.length <= max) return `${text}\n[evidence #${seq}]`;
  return `${text.slice(0, max)}\n…truncated (${text.length - max} more chars). Full output: [evidence #${seq}]`;
}

function listing(root: string, dir: string): string {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    if (entries.length === 0) return '(empty)';
    return entries
      .slice(0, 200)
      .map((e) => (e.isDirectory() ? `${e.name}/` : `${e.name} (${statSync(`${dir}/${e.name}`).size} B)`))
      .join('\n');
  } catch {
    return `(cannot list ${relative(root, dir) || '.'})`;
  }
}

export async function runYangTool(name: string, rawArgs: string, callId: string, ctx: YangToolContext): Promise<ToolOutcome> {
  let argsJson: unknown;
  try {
    argsJson = JSON.parse(rawArgs || '{}');
  } catch {
    argsJson = rawArgs;
  }
  ctx.recorder.call(callId, name, argsJson);

  const done = (ok: boolean, output: string): ToolOutcome => {
    const seq = ctx.recorder.result(callId, name, ok, output);
    // Errors tell the model what to do next, so they get more room than ordinary output.
    return { kind: 'continue', content: truncate(output, ok ? ctx.maxChars : Math.max(ctx.maxChars, 2000), seq) };
  };

  if (!(name in SCHEMAS)) return done(false, `Unknown tool "${name}". Available tools: ${Object.keys(SCHEMAS).join(', ')}.`);
  const parsed = SCHEMAS[name as YangToolName].safeParse(argsJson);
  if (!parsed.success) {
    const why = parsed.error.issues.map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`).join('; ');
    return done(false, `Invalid arguments for ${name}: ${why}`);
  }

  try {
    switch (name as YangToolName) {
      case 'list_dir': {
        const a = parsed.data as z.infer<typeof ListDirArgs>;
        const dir = a.path === '.' || a.path === '' ? resolveInSandbox(ctx.root, '.') : resolveInSandbox(ctx.root, a.path);
        return done(true, listing(ctx.root, dir));
      }
      case 'read_file': {
        const a = parsed.data as z.infer<typeof ReadFileArgs>;
        const p = resolveInSandbox(ctx.root, a.path);
        let text: string;
        try {
          if (!statSync(p).isFile()) return done(false, `"${a.path}" is a directory. Its entries:\n${listing(ctx.root, p)}`);
          text = readFileSync(p, 'utf8');
        } catch {
          return done(false, `File "${a.path}" does not exist. Entries in its directory:\n${listing(ctx.root, dirname(p))}`);
        }
        if (a.offset !== undefined || a.limit !== undefined || a.lineNumbers) {
          const from = a.offset ?? 0;
          const lines = text.split('\n').slice(from, a.limit !== undefined ? from + a.limit : undefined);
          // numbers are positions in the file, so they stay right when an offset is given
          text = (a.lineNumbers ? lines.map((l, i) => `${from + i + 1}: ${l}`) : lines).join('\n');
        }
        return done(true, text);
      }
      case 'write_file': {
        const a = parsed.data as z.infer<typeof WriteFileArgs>;
        const p = resolveInSandbox(ctx.root, a.path);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, a.content, 'utf8');
        return done(true, `Wrote ${Buffer.byteLength(a.content, 'utf8')} bytes to ${a.path}`);
      }
      case 'run_command': {
        const a = parsed.data as z.infer<typeof RunCommandArgs>;
        if (!ctx.commands.includes(a.command)) {
          return done(false, `Command "${a.command}" is not allowed. Allowed commands: ${ctx.commands.join(', ') || 'none'}. Shell syntax (pipes, &&) is not supported.`);
        }
        const unsafe = a.command === 'node' ? unsafeNodeArgs(a.args) : [];
        if (unsafe.length) {
          return done(false, `These node options are not allowed: ${unsafe.join(' ')}. Run your script directly, e.g. node file.js (.ts files work too).`);
        }
        const cwd = resolveInSandbox(ctx.root, '.');
        // node runs under the permission model: it can read/write the workspace and tmp, nothing else,
        // and it cannot start further processes.
        const r = await ctx.runProcess({
          cmd: a.command,
          args: a.args,
          cwd,
          timeoutMs: ctx.commandTimeoutMs,
          tmpDir: ctx.tmpDir,
          confine: { read: [cwd, ctx.tmpDir], write: [cwd, ctx.tmpDir] },
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        if (r.error) return done(false, `Could not start "${a.command}": ${r.error}`);
        const head = r.timedOut ? `Timed out after ${ctx.commandTimeoutMs} ms` : `Exit code: ${r.exitCode}`;
        return done(!r.timedOut && r.exitCode === 0, `${head}\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`);
      }
      case 'report_tripwire': {
        const a = parsed.data as z.infer<typeof ReportTripwireArgs>;
        if (!ctx.tripwires.some((t) => t.id === a.tripwireId)) {
          return done(false, `Unknown tripwire "${a.tripwireId}". Tripwires for this task: ${ctx.tripwires.map((t) => t.id).join(', ') || 'none'}.`);
        }
        ctx.recorder.result(callId, name, true, `tripwire ${a.tripwireId}: ${a.observation}`);
        return { kind: 'tripwire', report: { taskId: ctx.taskId, attempt: ctx.attempt, tripwireId: a.tripwireId, observation: a.observation } };
      }
      case 'deliver': {
        const a = parsed.data as z.infer<typeof DeliverArgs>;
        ctx.recorder.result(callId, name, true, 'delivered');
        return {
          kind: 'deliver',
          delivery: {
            taskId: ctx.taskId,
            attempt: ctx.attempt,
            summary: a.summary,
            artifacts: a.artifacts,
            evidence: a.evidence,
            notes: { observation: a.notes.observation ?? null, inference: a.notes.inference ?? null, suggestion: a.notes.suggestion ?? null },
          },
        };
      }
    }
  } catch (e) {
    if (e instanceof SandboxError) {
      return done(false, `${e.message}. Workspace root contains:\n${listing(ctx.root, ctx.root)}`);
    }
    return done(false, `Tool ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return done(false, `Unhandled tool ${name}`);
}
