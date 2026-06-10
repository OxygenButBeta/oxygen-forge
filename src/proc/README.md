# `oxygen-forge/proc`

The safe process layer everything else builds on. Encodes the Windows spawn rules so you can't get them wrong.

## The rules baked in

- **Never `shell: true`** — it strips backslashes from paths and args on Windows.
- **Never spawn `.cmd`/`.bat` wrappers** — `spawnSafe` throws if you try (EINVAL / quoting hell). Resolve and spawn the real `.exe`.
- **Long/multiline input goes via stdin**, not argv.
- **Real tree-kill** — `taskkill /t /f` on Windows, process-group signal on POSIX.
- **`ELECTRON_RUN_AS_NODE` can be stripped** per-spawn.

## Usage

```ts
import { spawnSafe, runCommand, TaskRegistry } from "oxygen-forge/proc";

// One-shot, buffered:
const r = await runCommand(process.execPath, ["-e", "console.log('hi')"], {
  timeoutMs: 5000,
  stripElectronRunAsNode: true,
});
console.log(r.code, r.stdout);

// Streaming + large stdin:
const handle = spawnSafe("git", ["apply", "--cached"], { stdin: bigDiffText });
handle.onStdout((chunk) => process.stdout.write(chunk));
const result = await handle.done; // never rejects on nonzero exit

// Track + kill long-running children:
const reg = new TaskRegistry();
const task = reg.spawn("dev-server", "node", ["server.js"], { pidFile: ".server.pid" });
await reg.kill(task.id); // tree-kills the whole process tree
```

`runCommand` and `handle.done` resolve with a nonzero `code` rather than throwing — check `code === 0` yourself. They throw only on **spawn failure** (`ProcSpawnError`) or **timeout** (`ProcTimeoutError`).

## PID-file pattern (killing grandchildren)

When a child spawns grandchildren you can't reach via the handle, have the grandchild write its pid to a file, then:

```ts
import { killByPidFile } from "oxygen-forge/proc";
await killByPidFile(".mcp-server.pid"); // tree-kills that pid, then removes the file
```
