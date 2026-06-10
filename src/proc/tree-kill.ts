import { spawn } from "node:child_process";

/**
 * Tree-kill a process and all its descendants.
 *
 * - Windows: `taskkill /pid <pid> /t /f` — the only reliable way to reap a
 *   process tree on Windows. `process.kill(pid)` does NOT kill children there.
 * - POSIX: kill the negative pid (process group). Falls back to killing the
 *   single pid if the group kill fails (e.g. the child wasn't detached).
 *
 * Resolves even if the process is already gone — killing a dead pid is a no-op
 * for our purposes, not an error.
 */
export function treeKill(pid: number, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  if (!pid || pid <= 0) return Promise.resolve();

  if (process.platform === "win32") {
    return new Promise<void>((resolve) => {
      // Spawn the real taskkill executable directly — no shell.
      const child = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
      child.on("error", () => resolve()); // taskkill missing or pid gone → ignore
      child.on("close", () => resolve());
    });
  }

  // POSIX
  return new Promise<void>((resolve) => {
    try {
      // Negative pid → signal the whole process group (requires detached:true at spawn).
      process.kill(-pid, signal);
    } catch {
      try {
        process.kill(pid, signal);
      } catch {
        /* already dead */
      }
    }
    resolve();
  });
}
