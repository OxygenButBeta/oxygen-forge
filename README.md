# oxygen-forge

Low-level, framework-agnostic building blocks for AI-powered **desktop** apps.

This is **not an app** — it's a clean, fully-typed library that future projects import. It holds the tools every AI coding/agent app needs (safe process spawning, a workspace-scoped filesystem, git, a typed NVIDIA NIM client, typed pub/sub, and a model-agnostic agent loop) behind a stable, documented, UI-free API.

Used by [**Oxygen Code**](https://github.com/OxygenButBeta/oxygen-code), the
desktop AI coding editor built on top of it. Not yet published to npm — consume
it as a sibling `file:` dependency:

```bash
git clone https://github.com/OxygenButBeta/oxygen-forge.git
cd oxygen-forge && npm install && npm run build
# in your app's package.json:  "oxygen-forge": "file:../oxygen-forge"
```

```ts
import { NimClient } from "oxygen-forge/nim";
import { Workspace } from "oxygen-forge/fs";
import { Agent, ToolRegistry } from "oxygen-forge/agent";
import { Git } from "oxygen-forge/git";
import { spawnSafe } from "oxygen-forge/proc";
import { TypedEmitter } from "oxygen-forge/events";
```

## Design philosophy

- **Library, not framework.** Zero UI dependencies. No Electron, no React. Nothing imports a renderer. An Electron/React/CLI app sits *on top* of this — never the reverse.
- **No global state.** Everything is either a pure function or a small class you instantiate with explicit config (`apiKey`, `cwd`, `signal`, …). Two apps in one process never collide.
- **Tree-shakeable, per-module.** Each module is independently importable (`oxygen-forge/git`, `oxygen-forge/fs`, …) with its own subpath export, so an app pulls in only what it uses.
- **Typed end to end.** No `any` in public signatures. Errors are typed classes you can `instanceof`, not strings.
- **Windows-first, cross-platform.** Built and tested on Windows (Node 18+), works on macOS/Linux. The process layer encodes the Windows spawn rules so you can't get them wrong.
- **Tests + docs alongside.** Every module has Vitest tests and a README with a usage snippet.

## Modules

| Module | Import | What it is |
| --- | --- | --- |
| **proc** | `oxygen-forge/proc` | The safe process layer everything builds on. [README](src/proc/README.md) |
| **fs** | `oxygen-forge/fs` | Workspace-scoped, traversal-safe file ops. [README](src/fs/README.md) |
| **git** | `oxygen-forge/git` | Typed git CLI wrapper + structured diff model. [README](src/git/README.md) |
| **nim** | `oxygen-forge/nim` | Typed NVIDIA NIM client (chat + image). [README](src/nim/README.md) |
| **events** | `oxygen-forge/events` | Typed pub/sub + optional cross-process bridge. [README](src/events/README.md) |
| **agent** | `oxygen-forge/agent` | Model-agnostic tool-using agent loop. [README](src/agent/README.md) |

Dependency order (also the build/test order): `proc → fs → git → nim → events → agent`.

## Lessons baked in

These are hard-won from building a similar system before. They're encoded in the API so they can't be forgotten:

1. **Never `shell: true` on Windows.** It strips backslashes from paths and args. `spawnSafe` never uses a shell — it spawns the real executable directly with an args array.
2. **Never spawn `.cmd`/`.bat` wrappers.** They go through `cmd.exe` and cause `EINVAL` / arg-quoting bugs. `spawnSafe` *throws* if you hand it one — resolve the real `.exe` (e.g. `node.exe`, not `npm.cmd`).
3. **Long/multiline input goes via stdin, not argv.** `spawnSafe`/`runCommand` take a `stdin` option; that's where big or quoted input belongs.
4. **`ELECTRON_RUN_AS_NODE` may be set globally.** Any helper launching an Electron-based bin can strip it (`stripElectronRunAsNode: true`).
5. **Real tree-kill.** `process.kill(pid)` doesn't reap children on Windows — `treeKill` uses `taskkill /t /f` there and a process-group signal on POSIX. For grandchildren you can't reach, there's a PID-file pattern in the `TaskRegistry`.
6. **Streaming must survive a *stalled* connection.** `streamChat` has an **idle-timeout watchdog** (abort if no bytes for N seconds), independent of the total timeout — because free/remote endpoints stall, they don't always error.
7. **Every network call is cancellable and typed.** Timeout, `AbortSignal`, typed errors (`RateLimitError`/`TimeoutError`/`ProviderError`/`AuthError`), and an optional fallback path.
8. **Don't trust model-native function-calling.** NIM models are wildly inconsistent at it. The agent ships a **defensive text-protocol** parser (tolerates fences, partial JSON, smart quotes, missing tags) and makes the extraction strategy pluggable (`auto` / `text-protocol` / `native-tools`).
9. **The agent operates inside a hard safety boundary.** `Workspace` resolves and asserts *every* path stays inside its root — `..` traversal and stray absolute paths throw.
10. **No `console.log` as an API.** Progress is a structured, typed event stream (`TypedEmitter` / async iterators) a host app renders however it likes.

## Develop

```bash
npm install
npm run typecheck   # tsc --noEmit, strict
npm test            # vitest, 82 tests
npm run build       # tsup → dist (ESM + CJS + .d.ts)
```

See [`examples/`](examples/) for three runnable scripts (chat streaming, the agent loop, a structured git diff). Two of them run offline with no API key.

## License

MIT. `private: false`-ready, but unpublished by design — import it directly or scope it (`@you/oxygen-forge`) if you ever publish.
