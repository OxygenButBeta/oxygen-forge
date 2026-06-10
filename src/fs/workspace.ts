import {
  mkdir,
  readFile,
  writeFile,
  appendFile,
  rm,
  rename as fsRename,
  cp as fsCp,
  stat as fsStat,
} from "node:fs/promises";
import path from "node:path";
import { PathEscapeError, EditNotFoundError, EditAmbiguousError } from "./errors.js";
import { buildTree, type TreeOptions, type TreeNode } from "./tree.js";
import { readTextSafeFromBuffer, type ReadSafeOptions, type ReadSafeResult } from "./read-safe.js";
import { watchDir, type WatchOptions, type FsWatcher } from "./watch.js";

export interface FileStat {
  path: string;
  size: number;
  isDir: boolean;
  mtimeMs: number;
}

export interface EditOptions {
  /** Replace every occurrence instead of requiring a unique match. */
  replaceAll?: boolean;
}

/**
 * A workspace-scoped, traversal-safe file API. EVERY path is resolved and
 * asserted to stay inside `root`. This is the safety boundary an agent operates
 * within — nothing it does can touch a file outside the workspace.
 */
export class Workspace {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /**
   * Resolve a relative path and assert it stays inside root.
   * Throws PathEscapeError for `..` traversal, absolute paths that escape, etc.
   */
  resolve(relPath: string): string {
    const abs = path.resolve(this.root, relPath);
    const rel = path.relative(this.root, abs);
    // Escapes if relative path climbs out (..) or is absolute (different drive on Windows).
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new PathEscapeError(relPath, this.root);
    }
    return abs;
  }

  async read(relPath: string, encoding: BufferEncoding = "utf8"): Promise<string> {
    return readFile(this.resolve(relPath), encoding);
  }

  async readBytes(relPath: string): Promise<Buffer> {
    return readFile(this.resolve(relPath));
  }

  /** Write a file, creating parent directories as needed. */
  async write(relPath: string, data: string | Buffer): Promise<void> {
    const abs = this.resolve(relPath);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, data);
  }

  /** Append, creating parent directories and the file as needed. */
  async append(relPath: string, data: string | Buffer): Promise<void> {
    const abs = this.resolve(relPath);
    await mkdir(path.dirname(abs), { recursive: true });
    await appendFile(abs, data);
  }

  /**
   * Exact-string replace, like a good editor's edit tool.
   * Fails if `oldString` is absent (EditNotFoundError) or appears more than once
   * without replaceAll (EditAmbiguousError) — so an agent can't silently corrupt
   * a file by matching the wrong spot.
   */
  async edit(
    relPath: string,
    oldString: string,
    newString: string,
    opts: EditOptions = {},
  ): Promise<{ replacements: number }> {
    const abs = this.resolve(relPath);
    const content = await readFile(abs, "utf8");

    const count = countOccurrences(content, oldString);
    if (count === 0) throw new EditNotFoundError(relPath);
    if (count > 1 && !opts.replaceAll) throw new EditAmbiguousError(relPath, count);

    const next = opts.replaceAll
      ? content.split(oldString).join(newString)
      : content.replace(oldString, newString);

    await writeFile(abs, next);
    return { replacements: opts.replaceAll ? count : 1 };
  }

  async delete(relPath: string, opts: { recursive?: boolean } = {}): Promise<void> {
    await rm(this.resolve(relPath), { recursive: opts.recursive ?? false, force: true });
  }

  /** Create a directory (and parents). No-op if it already exists. */
  async mkdir(relPath: string): Promise<void> {
    await mkdir(this.resolve(relPath), { recursive: true });
  }

  /**
   * Rename / move a path. Both ends are asserted inside the workspace. Creates
   * the destination's parent directory if needed. Throws if the destination
   * already exists (no silent overwrite).
   */
  async rename(fromRel: string, toRel: string): Promise<void> {
    const fromAbs = this.resolve(fromRel);
    const toAbs = this.resolve(toRel);
    if (await this.exists(toRel)) {
      throw new Error(`Destination already exists: ${toRel}`);
    }
    await mkdir(path.dirname(toAbs), { recursive: true });
    await fsRename(fromAbs, toAbs);
  }

  /**
   * Copy a file or directory (recursively). Both ends asserted inside the
   * workspace. Throws if the destination exists.
   */
  async copy(fromRel: string, toRel: string): Promise<void> {
    const fromAbs = this.resolve(fromRel);
    const toAbs = this.resolve(toRel);
    if (await this.exists(toRel)) {
      throw new Error(`Destination already exists: ${toRel}`);
    }
    await mkdir(path.dirname(toAbs), { recursive: true });
    await fsCp(fromAbs, toAbs, { recursive: true });
  }

  /** Absolute path for a workspace-relative path (asserted inside root). */
  absolute(relPath: string): string {
    return this.resolve(relPath);
  }

  async exists(relPath: string): Promise<boolean> {
    try {
      await fsStat(this.resolve(relPath));
      return true;
    } catch {
      return false;
    }
  }

  async stat(relPath: string): Promise<FileStat> {
    const abs = this.resolve(relPath);
    const s = await fsStat(abs);
    return {
      path: relPath,
      size: s.size,
      isDir: s.isDirectory(),
      mtimeMs: s.mtimeMs,
    };
  }

  /** Structured recursive listing, .gitignore-aware. */
  tree(opts?: TreeOptions): Promise<TreeNode> {
    return buildTree(this.root, opts);
  }

  /** Read a file safely: binary detection + max-bytes cap. */
  async readTextSafe(relPath: string, opts?: ReadSafeOptions): Promise<ReadSafeResult> {
    const buf = await readFile(this.resolve(relPath));
    return readTextSafeFromBuffer(buf, opts);
  }

  /** Debounced, structured watcher rooted at the workspace. */
  watch(opts?: WatchOptions): FsWatcher {
    return watchDir(this.root, opts);
  }
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}
