import { spawn, type ChildProcess } from "node:child_process";
import { ProcSpawnError, ProcTimeoutError } from "./errors.js";
import { treeKill } from "./tree-kill.js";

export interface SpawnSafeOptions {
  cwd?: string;
  /** Extra env vars merged over (a copy of) process.env. */
  env?: Record<string, string>;
  /**
   * Strip ELECTRON_RUN_AS_NODE from the child env before launching.
   * The host environment may set this globally; an Electron-based binary
   * launched with it set will misbehave (run as plain Node). Default: false.
   */
  stripElectronRunAsNode?: boolean;
  /**
   * Data written to the child's stdin, then stdin is closed.
   * ALWAYS prefer this over argv for long or multiline input — on Windows,
   * large/quoted argv is where path-mangling and length limits bite.
   */
  stdin?: string | Buffer;
  signal?: AbortSignal;
  /** Tree-kill the child after this many ms. Surfaces as ProcTimeoutError on `done`. */
  timeoutMs?: number;
  /** 'pipe' (default) captures streams; 'inherit' forwards to the parent tty. */
  stdio?: "pipe" | "inherit";
}

export interface ProcResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** True if we killed it (timeout or abort), false if the program exited on its own. */
  killed: boolean;
}

export interface ProcHandle {
  readonly pid: number | undefined;
  readonly stdout: AsyncIterable<Buffer>;
  readonly stderr: AsyncIterable<Buffer>;
  onStdout(cb: (chunk: Buffer) => void): () => void;
  onStderr(cb: (chunk: Buffer) => void): () => void;
  /** Resolves with exit info. Rejects only on spawn failure or timeout, never on nonzero exit. */
  readonly done: Promise<ProcResult>;
  /** Tree-kill the child and all descendants. */
  kill(signal?: NodeJS.Signals): Promise<void>;
  writeStdin(data: string | Buffer): void;
  endStdin(): void;
}

// Wrappers we refuse to spawn on Windows: they go through cmd.exe and EINVAL/quoting hell.
const FORBIDDEN_EXT = /\.(cmd|bat)$/i;

/**
 * Spawn the REAL executable directly. Enforces the hard-won Windows rules:
 *   - never `shell: true` (it strips backslashes from paths/args)
 *   - never spawn a .cmd/.bat wrapper (EINVAL / quoting hell)
 *   - long/multiline input goes via stdin, not argv
 *
 * Throws ProcSpawnError synchronously if you hand it a .cmd/.bat path.
 */
export function spawnSafe(exe: string, args: string[] = [], opts: SpawnSafeOptions = {}): ProcHandle {
  if (FORBIDDEN_EXT.test(exe)) {
    throw new ProcSpawnError(
      `Refusing to spawn a .cmd/.bat wrapper ("${exe}"). Resolve and spawn the real executable ` +
        `(e.g. node.exe, not npm.cmd). Shell wrappers cause EINVAL and arg-quoting bugs on Windows.`,
      exe,
      args,
    );
  }

  const env = buildEnv(opts);
  const useStdin = opts.stdin !== undefined;
  const stdioMode = opts.stdio ?? "pipe";

  let child: ChildProcess;
  try {
    child = spawn(exe, args, {
      cwd: opts.cwd,
      env,
      // CRITICAL: never shell:true. windowsHide avoids flashing console windows.
      shell: false,
      windowsHide: true,
      // Detach on POSIX so we can signal the whole process group in treeKill.
      detached: process.platform !== "win32",
      stdio:
        stdioMode === "inherit"
          ? "inherit"
          : [useStdin ? "pipe" : "ignore", "pipe", "pipe"],
    });
  } catch (err) {
    throw new ProcSpawnError(`Failed to spawn "${exe}": ${(err as Error).message}`, exe, args, err);
  }

  const stdoutCbs = new Set<(c: Buffer) => void>();
  const stderrCbs = new Set<(c: Buffer) => void>();

  if (stdioMode === "pipe") {
    child.stdout?.on("data", (c: Buffer) => stdoutCbs.forEach((cb) => cb(c)));
    child.stderr?.on("data", (c: Buffer) => stderrCbs.forEach((cb) => cb(c)));
  }

  // Write stdin payload, then close it so programs reading to EOF proceed.
  if (useStdin && child.stdin) {
    child.stdin.write(opts.stdin!);
    child.stdin.end();
  }

  let timedOut = false;
  let aborted = false;

  const timer =
    opts.timeoutMs && opts.timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          if (child.pid) void treeKill(child.pid, "SIGKILL");
        }, opts.timeoutMs)
      : undefined;

  const onAbort = () => {
    aborted = true;
    if (child.pid) void treeKill(child.pid, "SIGTERM");
  };
  if (opts.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }

  const done = new Promise<ProcResult>((resolve, reject) => {
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(new ProcSpawnError(`Process error for "${exe}": ${err.message}`, exe, args, err));
    });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      if (timedOut) {
        reject(new ProcTimeoutError(exe, args, opts.timeoutMs!));
        return;
      }
      resolve({ code, signal, killed: aborted });
    });
  });

  return {
    get pid() {
      return child.pid;
    },
    stdout: streamFor(stdoutCbs, () => child.stdout),
    stderr: streamFor(stderrCbs, () => child.stderr),
    onStdout(cb) {
      stdoutCbs.add(cb);
      return () => stdoutCbs.delete(cb);
    },
    onStderr(cb) {
      stderrCbs.add(cb);
      return () => stderrCbs.delete(cb);
    },
    done,
    async kill(signal) {
      if (child.pid) await treeKill(child.pid, signal);
    },
    writeStdin(data) {
      child.stdin?.write(data);
    },
    endStdin() {
      child.stdin?.end();
    },
  };
}

function buildEnv(opts: SpawnSafeOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env };
  if (opts.stripElectronRunAsNode) {
    delete env.ELECTRON_RUN_AS_NODE;
  }
  return env;
}

/** Bridge the data-callback fan-out into an async iterable for `for await`. */
function streamFor(
  cbs: Set<(c: Buffer) => void>,
  getStream: () => NodeJS.ReadableStream | null | undefined,
): AsyncIterable<Buffer> {
  return {
    [Symbol.asyncIterator]() {
      const queue: Buffer[] = [];
      let resolveNext: ((r: IteratorResult<Buffer>) => void) | null = null;
      let ended = false;

      const push = (c: Buffer) => {
        if (resolveNext) {
          resolveNext({ value: c, done: false });
          resolveNext = null;
        } else {
          queue.push(c);
        }
      };
      const end = () => {
        ended = true;
        if (resolveNext) {
          resolveNext({ value: undefined as unknown as Buffer, done: true });
          resolveNext = null;
        }
      };

      cbs.add(push);
      const stream = getStream();
      stream?.on("end", end);
      stream?.on("close", end);

      return {
        next(): Promise<IteratorResult<Buffer>> {
          if (queue.length) return Promise.resolve({ value: queue.shift()!, done: false });
          if (ended) return Promise.resolve({ value: undefined as unknown as Buffer, done: true });
          return new Promise((resolve) => (resolveNext = resolve));
        },
        return(): Promise<IteratorResult<Buffer>> {
          cbs.delete(push);
          return Promise.resolve({ value: undefined as unknown as Buffer, done: true });
        },
      };
    },
  };
}
