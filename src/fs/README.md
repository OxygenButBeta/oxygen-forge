# `oxygen-forge/fs`

Workspace-scoped, traversal-safe file operations. The `Workspace` class is the safety boundary an agent operates within: **every** path is resolved and asserted to stay inside the root, so nothing can escape via `..` or an absolute path.

## Usage

```ts
import { Workspace } from "oxygen-forge/fs";

const ws = new Workspace("/path/to/project");

await ws.write("src/index.ts", "export const x = 1;\n"); // mkdir -p built in
const text = await ws.read("src/index.ts");

// Editor-style exact replace: fails if not found or ambiguous
await ws.edit("src/index.ts", "const x = 1", "const x = 2");

// Structured, .gitignore-aware tree (not a string)
const tree = await ws.tree({ includeSizes: true, maxDepth: 3 });

// Binary-safe read with a byte cap
const r = await ws.readTextSafe("assets/logo.png");
if (r.kind === "binary") console.log(`binary (${r.bytes} bytes): ${r.reason}`);

// Debounced live watcher for a UI file tree
const watcher = ws.watch({ debounceMs: 150 });
const off = watcher.onChange((batch) => refreshTree(batch));
// later: off(); await watcher.close();
```

## Safety guarantees

- `ws.resolve(rel)` throws `PathEscapeError` for any path that resolves outside the root.
- `ws.edit()` throws `EditNotFoundError` if the old string is missing and `EditAmbiguousError` if it appears more than once (pass `{ replaceAll: true }` to override). An agent can't silently corrupt a file by matching the wrong spot.
- `ws.readTextSafe()` returns a `{ kind: "binary" }` marker instead of dumping raw bytes, and caps text at `maxBytes` (default 1 MiB).

## Default ignores

`tree()` and `watch()` ignore `node_modules`, `.git`, `dist`, `build`, `out`, `.next`, `.turbo`, `.cache`, `coverage`, `.DS_Store`, `*.log` by default, plus the root `.gitignore`. Add more via `ignore: [...]`, or disable defaults with `noDefaultIgnores: true`.
