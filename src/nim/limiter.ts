export type SettledResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: Error };

/**
 * Run promise-returning tasks at most `concurrency` at a time.
 * NEVER rejects: a failing task becomes { ok: false, error } in the result
 * array, in input order. Free/remote endpoints fail often — one bad request
 * must not sink the whole batch.
 */
export async function runLimited<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
): Promise<SettledResult<T>[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results: SettledResult<T>[] = new Array(tasks.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = next++;
      if (index >= tasks.length) return;
      try {
        const value = await tasks[index]!();
        results[index] = { ok: true, value };
      } catch (err) {
        results[index] = {
          ok: false,
          error: err instanceof Error ? err : new Error(String(err)),
        };
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
