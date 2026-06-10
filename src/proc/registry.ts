import { readFile, writeFile, unlink } from "node:fs/promises";
import { spawnSafe, type ProcHandle, type SpawnSafeOptions } from "./spawn-safe.js";
import { treeKill } from "./tree-kill.js";

export interface TrackedTask {
  id: string;
  label: string;
  handle: ProcHandle;
  startedAt: number;
  /** If set, a file containing this task's pid was written here. */
  pidFile?: string;
}

export interface TrackSpawnOptions extends SpawnSafeOptions {
  /**
   * Write the child's pid to this file on spawn. Useful when the child spawns
   * grandchildren you can't reach via the handle: the grandchild can write its
   * own pid here, and you tree-kill it later via killByPidFile().
   */
  pidFile?: string;
}

let counter = 0;
function nextId(): string {
  counter += 1;
  return `task_${counter}_${process.pid}`;
}

/**
 * Tracks long-running child processes so a host app can list and kill them.
 * No global state — instantiate one registry per app/session.
 */
export class TaskRegistry {
  private tasks = new Map<string, TrackedTask>();

  /** Spawn a tracked process. Auto-removes itself from the registry on exit. */
  spawn(label: string, exe: string, args: string[] = [], opts: TrackSpawnOptions = {}): TrackedTask {
    const handle = spawnSafe(exe, args, opts);
    const task = this.track(label, handle, { pidFile: opts.pidFile });
    if (opts.pidFile && handle.pid !== undefined) {
      void writeFile(opts.pidFile, String(handle.pid), "utf8").catch(() => {});
    }
    return task;
  }

  /** Track an externally-created handle. */
  track(label: string, handle: ProcHandle, opts: { pidFile?: string } = {}): TrackedTask {
    const task: TrackedTask = {
      id: nextId(),
      label,
      handle,
      startedAt: Date.now(),
      pidFile: opts.pidFile,
    };
    this.tasks.set(task.id, task);
    void handle.done.finally(() => {
      this.tasks.delete(task.id);
      if (task.pidFile) void unlink(task.pidFile).catch(() => {});
    });
    return task;
  }

  list(): TrackedTask[] {
    return [...this.tasks.values()];
  }

  get(id: string): TrackedTask | undefined {
    return this.tasks.get(id);
  }

  async kill(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) return;
    await task.handle.kill();
    if (task.pidFile) await killByPidFile(task.pidFile).catch(() => {});
    this.tasks.delete(id);
  }

  async killAll(): Promise<void> {
    await Promise.all([...this.tasks.keys()].map((id) => this.kill(id)));
  }

  /** Read a pid from a pid-file and tree-kill it (for grandchildren). */
  killByPidFile(pidFile: string): Promise<void> {
    return killByPidFile(pidFile);
  }
}

/** Standalone: read a pid from a file and tree-kill that process tree. */
export async function killByPidFile(pidFile: string, signal?: NodeJS.Signals): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(pidFile, "utf8");
  } catch {
    return; // no file → nothing to kill
  }
  const pid = Number.parseInt(raw.trim(), 10);
  if (Number.isFinite(pid) && pid > 0) {
    await treeKill(pid, signal);
  }
  await unlink(pidFile).catch(() => {});
}
