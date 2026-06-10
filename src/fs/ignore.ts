import { readFile } from "node:fs/promises";
import path from "node:path";
import ignoreImport, { type Ignore } from "ignore";

// `ignore`'s default export is the factory at runtime, but under NodeNext the
// imported binding may surface as a namespace whose `.default` is the function.
// Normalize via unknown to the callable factory.
const candidate = ignoreImport as unknown as
  | (() => Ignore)
  | { default: () => Ignore };
const ignoreFactory: () => Ignore =
  typeof candidate === "function" ? candidate : candidate.default;

/** Sensible defaults so a tree() of a typical repo doesn't drown in noise. */
export const DEFAULT_IGNORES: readonly string[] = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  ".DS_Store",
  "*.log",
  // Unity — these are auto-generated and can hold TENS OF THOUSANDS of files;
  // scanning them freezes a tree()/search of a Unity project.
  "Library",
  "Temp",
  "Obj",
  "obj",
  "Logs",
  "UserSettings",
  "MemoryCaptures",
  "Build",
  "Builds",
  ".vs",
  "*.csproj",
  "*.sln",
  // .NET / general build + IDE noise
  "bin",
  ".idea",
  ".gradle",
  "target",
  "__pycache__",
  ".venv",
  "venv",
];

export interface IgnoreMatcher {
  /** True if the given path (relative to root, POSIX separators) should be ignored. */
  ignores(relPath: string, isDir: boolean): boolean;
}

/**
 * Build an ignore matcher from default ignores, explicit globs, and optionally
 * the root .gitignore. `ignore` expects POSIX-style relative paths.
 */
export async function buildIgnoreMatcher(opts: {
  root: string;
  extra?: string[];
  useDefaults?: boolean;
  useGitignore?: boolean;
}): Promise<IgnoreMatcher> {
  const ig: Ignore = ignoreFactory();

  if (opts.useDefaults !== false) ig.add([...DEFAULT_IGNORES]);
  if (opts.extra?.length) ig.add(opts.extra);

  if (opts.useGitignore !== false) {
    try {
      const content = await readFile(path.join(opts.root, ".gitignore"), "utf8");
      ig.add(content);
    } catch {
      /* no .gitignore → fine */
    }
  }

  return {
    ignores(relPath: string, isDir: boolean): boolean {
      // `ignore` throws on empty/absolute paths and wants forward slashes.
      let p = relPath.split(path.sep).join("/");
      if (!p || p === ".") return false;
      if (isDir && !p.endsWith("/")) p += "/";
      return ig.ignores(p);
    },
  };
}
