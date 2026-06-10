# Changelog

All notable changes to `oxygen-forge` are documented here. This project adheres to
[Semantic Versioning](https://semver.org/).

## [0.1.0] — 2026-06-08

Initial release. Six independently-importable, framework-agnostic modules.

### Added

- **`oxygen-forge/proc`** — safe process layer: `spawnSafe` (no `shell`, refuses
  `.cmd`/`.bat`, stdin for large input, `ELECTRON_RUN_AS_NODE` stripping),
  `runCommand`, real `treeKill` (taskkill on Windows / process-group on POSIX),
  `TaskRegistry` with a PID-file pattern for killing grandchildren.
- **`oxygen-forge/fs`** — `Workspace` class enforcing a path-traversal safety
  boundary; `read`/`write`/`edit`/`append`/`delete`/`exists`/`stat`; editor-style
  unique-match `edit`; `.gitignore`-aware structured `tree`; binary-safe
  `readTextSafe`; debounced structured file `watch`.
- **`oxygen-forge/git`** — typed CLI wrapper (`status`, `diff`, `log`, branch ops);
  `parseUnifiedDiff()` producing a per-hunk structured model with resolved line
  numbers. No interactive flags, no auto-push/commit.
- **`oxygen-forge/nim`** — typed NVIDIA NIM client: `streamChat` with an idle-timeout
  watchdog and dual content/reasoning channels, non-streaming `chat`,
  `generateImage` with dimension snapping, a static model catalog + live
  `listModels`, typed errors (`AuthError`/`RateLimitError`/`TimeoutError`/
  `ProviderError`), and a `runLimited` concurrency limiter that never rejects.
- **`oxygen-forge/events`** — `TypedEmitter` pub/sub + an optional cross-process
  bridge (named pipe / unix socket) over newline-delimited JSON.
- **`oxygen-forge/agent`** — model-agnostic agent loop with a `ToolRegistry`, JSON
  Schema validation, pluggable call extraction (`auto` / `text-protocol` /
  `native-tools`) with a defensive text-protocol parser, a typed event stream,
  and per-step / total / abort / max-failure guards.

### Build

- Dual ESM + CJS output with full `.d.ts` via tsup. Subpath exports per module.
- 82 Vitest tests across all modules.
