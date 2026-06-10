import { spawnSafe, type SpawnSafeOptions, type ProcResult } from "./spawn-safe.js";

export interface RunResult extends ProcResult {
  stdout: string;
  stderr: string;
}

export interface RunCommandOptions extends SpawnSafeOptions {
  /** Max bytes to buffer per stream before truncating (default 10 MiB). */
  maxBuffer?: number;
  encoding?: BufferEncoding;
}

/**
 * Run a command to completion, buffering stdout/stderr into strings.
 * Built on spawnSafe, so it inherits all the Windows safety rules.
 *
 * Resolves with a nonzero exit code in `code` — it does NOT throw on a failed
 * command. It throws only on spawn failure (ProcSpawnError) or timeout
 * (ProcTimeoutError). Check `result.code === 0` yourself.
 */
export async function runCommand(
  exe: string,
  args: string[] = [],
  opts: RunCommandOptions = {},
): Promise<RunResult> {
  const encoding = opts.encoding ?? "utf8";
  const maxBuffer = opts.maxBuffer ?? 10 * 1024 * 1024;

  const handle = spawnSafe(exe, args, opts);

  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let outLen = 0;
  let errLen = 0;

  handle.onStdout((c) => {
    if (outLen < maxBuffer) {
      outChunks.push(c);
      outLen += c.length;
    }
  });
  handle.onStderr((c) => {
    if (errLen < maxBuffer) {
      errChunks.push(c);
      errLen += c.length;
    }
  });

  const result = await handle.done;

  return {
    ...result,
    stdout: Buffer.concat(outChunks).toString(encoding),
    stderr: Buffer.concat(errChunks).toString(encoding),
  };
}
