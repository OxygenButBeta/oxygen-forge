/** Base error for the proc module. Carries the offending executable + args. */
export class ProcError extends Error {
  readonly exe: string;
  readonly args: string[];
  constructor(message: string, exe: string, args: string[]) {
    super(message);
    this.name = "ProcError";
    this.exe = exe;
    this.args = args;
  }
}

/** The child was killed by our own timeout or AbortSignal, not by exiting. */
export class ProcTimeoutError extends ProcError {
  readonly timeoutMs: number;
  constructor(exe: string, args: string[], timeoutMs: number) {
    super(`Process timed out after ${timeoutMs}ms: ${exe}`, exe, args);
    this.name = "ProcTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/** The OS failed to spawn the process at all (ENOENT, EINVAL, EACCES, ...). */
export class ProcSpawnError extends ProcError {
  override readonly cause?: unknown;
  constructor(message: string, exe: string, args: string[], cause?: unknown) {
    super(message, exe, args);
    this.name = "ProcSpawnError";
    this.cause = cause;
  }
}
