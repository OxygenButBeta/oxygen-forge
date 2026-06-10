import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "proc/index": "src/proc/index.ts",
    "fs/index": "src/fs/index.ts",
    "git/index": "src/git/index.ts",
    "nim/index": "src/nim/index.ts",
    "events/index": "src/events/index.ts",
    "agent/index": "src/agent/index.ts",
    "history/index": "src/history/index.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  treeshake: true,
  target: "node18",
  // runtime deps (incl. the native better-sqlite3) stay external — never bundle them
  external: ["chokidar", "ignore", "better-sqlite3"],
});
