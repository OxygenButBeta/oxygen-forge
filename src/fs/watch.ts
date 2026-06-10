import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import { DEFAULT_IGNORES } from "./ignore.js";

export interface WatchOptions {
  /** Coalesce changes within this window into a single batch (default 150ms). */
  debounceMs?: number;
  /** Extra ignore globs merged with the defaults. */
  ignore?: string[];
  /** Disable the built-in default ignores. */
  noDefaultIgnores?: boolean;
}

export interface FsChangeEvent {
  type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
  /** Path relative to the watched root, POSIX separators. */
  path: string;
}

export interface FsWatcher {
  /** Subscribe to batched change events. Returns an unsubscribe fn. */
  onChange(cb: (events: FsChangeEvent[]) => void): () => void;
  close(): Promise<void>;
}

/**
 * Debounced, structured file watcher built on chokidar. Emits batches of
 * change events — ideal for refreshing a live file tree in a UI without
 * thrashing on every keystroke-save.
 */
export function watchDir(root: string, opts: WatchOptions = {}): FsWatcher {
  const debounceMs = opts.debounceMs ?? 150;
  const ignored = [
    ...(opts.noDefaultIgnores ? [] : DEFAULT_IGNORES.map((p) => `**/${p}/**`)),
    ...(opts.ignore ?? []),
  ];

  const watcher: FSWatcher = chokidar.watch(root, {
    ignored,
    ignoreInitial: true,
    persistent: true,
  });

  const subscribers = new Set<(events: FsChangeEvent[]) => void>();
  let pending: FsChangeEvent[] = [];
  let timer: NodeJS.Timeout | null = null;

  const flush = () => {
    timer = null;
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    subscribers.forEach((cb) => cb(batch));
  };

  const enqueue = (type: FsChangeEvent["type"], abs: string) => {
    const rel = path.relative(root, abs).split(path.sep).join("/");
    pending.push({ type, path: rel });
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  };

  watcher
    .on("add", (p) => enqueue("add", p))
    .on("change", (p) => enqueue("change", p))
    .on("unlink", (p) => enqueue("unlink", p))
    .on("addDir", (p) => enqueue("addDir", p))
    .on("unlinkDir", (p) => enqueue("unlinkDir", p));

  return {
    onChange(cb) {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    async close() {
      if (timer) clearTimeout(timer);
      subscribers.clear();
      await watcher.close();
    },
  };
}
