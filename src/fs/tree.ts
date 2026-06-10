import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { buildIgnoreMatcher } from "./ignore.js";

export interface TreeOptions {
  maxDepth?: number;
  /** Honor .gitignore at the root (default true). */
  gitignore?: boolean;
  /** Extra ignore globs merged with the defaults. */
  ignore?: string[];
  /** Disable the built-in default ignores (node_modules, .git, dist, ...). */
  noDefaultIgnores?: boolean;
  includeSizes?: boolean;
}

export interface TreeNode {
  name: string;
  /** Path relative to the tree root, POSIX separators. "" for the root node. */
  path: string;
  type: "file" | "dir";
  size?: number;
  children?: TreeNode[];
}

/** Recursively list a directory into a structured tree (not a string). */
export async function buildTree(root: string, opts: TreeOptions = {}): Promise<TreeNode> {
  const matcher = await buildIgnoreMatcher({
    root,
    extra: opts.ignore,
    useDefaults: !opts.noDefaultIgnores,
    useGitignore: opts.gitignore !== false,
  });
  const maxDepth = opts.maxDepth ?? Infinity;

  async function walk(absDir: string, relDir: string, depth: number): Promise<TreeNode> {
    const node: TreeNode = {
      name: relDir === "" ? path.basename(root) : path.basename(relDir),
      path: relDir,
      type: "dir",
      children: [],
    };
    if (depth >= maxDepth) return node;

    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return node; // unreadable dir → empty
    }

    entries.sort((a, b) => {
      // dirs first, then alphabetical
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      const childRel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
      const isDir = entry.isDirectory();
      if (matcher.ignores(childRel, isDir)) continue;

      const childAbs = path.join(absDir, entry.name);
      if (isDir) {
        node.children!.push(await walk(childAbs, childRel, depth + 1));
      } else {
        const fileNode: TreeNode = { name: entry.name, path: childRel, type: "file" };
        if (opts.includeSizes) {
          try {
            fileNode.size = (await stat(childAbs)).size;
          } catch {
            /* ignore */
          }
        }
        node.children!.push(fileNode);
      }
    }
    return node;
  }

  return walk(root, "", 0);
}
