/**
 * The core as a child process: `node <kernel>/bin/nimbi.mjs run` in its run folder, with the tokens made for
 * this run in its environment (NIMBI_LAUNCH_TOKENS; never written anywhere), its output kept in a log file,
 * and stopped by typing exit (then killed if it does not stop).
 */
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';

export type LaunchToken = { name: string; token: string; permissions: string[] };

/** A fresh token for one run. */
export const newToken = () => randomBytes(32).toString('base64url');

/** The tokens for this run: the desktop's own (everything, for the GUI later) and the body's (observe). */
export function makeTokens(): { desktop: LaunchToken; body: LaunchToken } {
  return {
    desktop: { name: 'desktop', token: newToken(), permissions: ['observe', 'talk', 'control', 'memory', 'admin'] },
    body: { name: 'body', token: newToken(), permissions: ['observe'] },
  };
}

/** The kernel's bin/nimbi.mjs: as given, or the one the run folder has installed, or the one next to this. */
export function findKernel(given: string | null, runDir: string, here: string): string {
  if (given) {
    if (!existsSync(given)) throw new Error(`no kernel at ${given}`);
    return given;
  }
  try {
    return join(dirname(createRequire(join(runDir, 'noop.js')).resolve('@arklight/nimbi-kernel/package.json')), 'bin', 'nimbi.mjs');
  } catch {
    // during development, side by side
    const side = join(here, '..', '..', 'nimbi-kernel', 'bin', 'nimbi.mjs');
    if (existsSync(side)) return side;
    throw new Error(`cannot find the kernel from ${runDir}; give --kernel <path to bin/nimbi.mjs>`);
  }
}

/** Whether something already listens at a ws:// address (a core already running: not a second one). */
export function listening(url: string, timeoutMs = 800): Promise<boolean> {
  const u = new URL(url);
  return new Promise((done) => {
    const s = createConnection({ host: u.hostname, port: Number(u.port || 80) });
    const end = (v: boolean) => {
      s.destroy();
      done(v);
    };
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
    s.setTimeout(timeoutMs, () => end(false));
  });
}

/** How far a core's start is: modules started (or failed) of all. total is 0 until the kernel has said. */
export type StartProgress = { done: number; total: number };

/** Reads one line of the core's output into its start progress; the same object when the line says nothing of it. */
export function startProgress(line: string, p: StartProgress): StartProgress {
  const n = /kernel: starting (\d+) modules/.exec(line);
  if (n) return { done: 0, total: Number(n[1]) };
  if (p.total && /kernel: \S+ (?:started|failed to start)/.test(line)) return { done: Math.min(p.done + 1, p.total), total: p.total };
  return p;
}

export class CoreProcess {
  private child: ChildProcess | null = null;
  /** The last lines it wrote to stderr (why it stopped, when it did). */
  errLines: string[] = [];
  onExit: ((code: number | null) => void) | null = null;
  /** How far its start is, each time a module has started. */
  onProgress: ((p: StartProgress) => void) | null = null;
  progress: StartProgress = { done: 0, total: 0 };

  constructor(
    private readonly o: { kernel: string; runDir: string; logFile: string; tokens: LaunchToken[]; node?: string; env?: Record<string, string> },
  ) {}

  start(): void {
    mkdirSync(dirname(this.o.logFile), { recursive: true });
    const log = createWriteStream(this.o.logFile, { flags: 'a' });
    log.write(`\n---- ${new Date().toISOString()} started by the desktop ----\n`);
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.o.env, NIMBI_LAUNCH_TOKENS: JSON.stringify(this.o.tokens) };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(this.o.node ?? 'node', [this.o.kernel, 'run'], {
      cwd: this.o.runDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout!.pipe(log, { end: false });
    let rest = '';
    child.stdout!.on('data', (b: Buffer) => {
      const lines = (rest + String(b)).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const l of lines) {
        const p = startProgress(l, this.progress);
        if (p === this.progress) continue;
        this.progress = p;
        this.onProgress?.(p);
      }
    });
    child.stderr!.pipe(log, { end: false });
    // its last words, to say why when it stops at start
    child.stderr!.on('data', (b: Buffer) => {
      this.errLines = [...this.errLines, ...String(b).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)].slice(-5);
    });
    child.on('exit', (code) => {
      log.end(`---- stopped (${code}) ----\n`);
      this.child = null;
      this.onExit?.(code);
    });
    this.child = child;
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** Types exit; kills it if it has not stopped after waitMs. */
  stop(waitMs = 15_000): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((done) => {
      const t = setTimeout(() => child.kill(), waitMs);
      child.once('exit', () => {
        clearTimeout(t);
        done();
      });
      child.stdin!.write('exit\n');
    });
  }
}
