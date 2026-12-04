import { spawn } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';

/*
 * Child processes for checks (and, injected from outside, for yang's run_command).
 * Never through a shell, always with a timeout, always with a minimal environment so that
 * no API key reaches code that yang wrote.
 */

export interface SpawnRequest {
  cmd: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  /** Directory used as TEMP/TMP for the child. */
  tmpDir: string;
  stdin?: string;
  signal?: AbortSignal;
  /**
   * For `node`: run under Node's permission model. File reads/writes are limited to these
   * directories; spawning further processes, workers, addons and WASI are denied.
   */
  confine?: { read: string[]; write: string[] };
}

export { unsafeNodeArgs } from '@taiyi/protocol';

function nodeVersion(v: string): [number, number] {
  const [major = 0, minor = 0] = v.replace(/^v/, '').split('.').map(Number);
  return [major, minor];
}
const atLeast = (v: [number, number], major: number, minor: number) => v[0] > major || (v[0] === major && v[1] >= minor);

/**
 * Flags this Node needs for what the dojo relies on, which became unflagged at different versions:
 * type stripping for .ts (22.18 / 23.6) and the stable permission flag (22.13 / 23.5).
 */
export function nodeFeatureFlags(version = process.versions.node): { stripTypes: string[]; permission: string } {
  const v = nodeVersion(version);
  const stripUnflagged = v[0] >= 24 || (v[0] === 23 && atLeast(v, 23, 6)) || (v[0] === 22 && atLeast(v, 22, 18));
  const permissionStable = v[0] >= 24 || (v[0] === 23 && atLeast(v, 23, 5)) || (v[0] === 22 && atLeast(v, 22, 13));
  return {
    stripTypes: stripUnflagged ? [] : ['--experimental-strip-types'],
    permission: permissionStable ? '--permission' : '--experimental-permission',
  };
}

export function confinedNodeArgs(confine: { read: string[]; write: string[] }, version = process.versions.node): string[] {
  return [nodeFeatureFlags(version).permission, ...confine.read.map((d) => `--allow-fs-read=${d}`), ...confine.write.map((d) => `--allow-fs-write=${d}`)];
}

export interface SpawnResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  /** Set when the process could not be started at all. */
  error?: string;
}

export type Spawner = (req: SpawnRequest) => Promise<SpawnResult>;

const MAX_CAPTURE = 1_000_000;

export function minimalEnv(tmpDir: string): NodeJS.ProcessEnv {
  const nodeDir = dirname(process.execPath);
  const env: NodeJS.ProcessEnv = { TEMP: tmpDir, TMP: tmpDir, TMPDIR: tmpDir };
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot ?? 'C:\\Windows';
    env.SystemRoot = sysRoot;
    env.PATH = [nodeDir, join(sysRoot, 'System32')].join(delimiter);
    // Windows fills in identity variables a child is started without, so they are set explicitly:
    // code the executor wrote must not learn the host's user name, domain or machine name.
    env.USERNAME = 'sandbox';
    env.USERDOMAIN = 'sandbox';
    env.COMPUTERNAME = 'sandbox';
    env.USERPROFILE = tmpDir;
    env.HOMEPATH = '';
    env.LOGONSERVER = '';
  } else {
    env.PATH = [nodeDir, '/usr/bin', '/bin'].join(delimiter);
  }
  return env;
}

/** Resolve an allow-listed command name to an executable. "node" always means this Node binary. */
export function resolveCommand(cmd: string): string {
  return cmd === 'node' ? process.execPath : cmd;
}

export const nodeSpawner: Spawner = (req) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const finish = (r: SpawnResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };

    const args =
      req.cmd === 'node' ? [...nodeFeatureFlags().stripTypes, ...(req.confine ? confinedNodeArgs(req.confine) : []), ...req.args] : req.args;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(resolveCommand(req.cmd), args, {
        cwd: req.cwd,
        shell: false,
        env: minimalEnv(req.tmpDir),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, aborted: false, error: String(e) });
      return;
    }

    const kill = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, req.timeoutMs);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    if (req.signal?.aborted) onAbort();
    req.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString('utf8');
    });
    child.on('error', (e) => finish({ exitCode: null, stdout, stderr, timedOut, aborted, error: e.message }));
    child.on('close', (code) => finish({ exitCode: code, stdout, stderr, timedOut, aborted }));

    child.stdin?.on('error', () => {
      /* child may exit before reading stdin */
    });
    if (req.stdin !== undefined) child.stdin?.end(req.stdin);
    else child.stdin?.end();
  });
