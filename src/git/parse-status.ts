import type { GitStatus, GitFileChange, ChangeStatus } from "./types.js";

const CODE_MAP: Record<string, ChangeStatus> = {
  A: "added",
  M: "modified",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "modified", // type change
};

/**
 * Parse `git status --porcelain=v1 -z --branch` output into a structured status.
 * Records are NUL-separated; rename/copy records carry an extra NUL-separated
 * source path. The first record (`# branch.*`) carries branch info when -b is used
 * with the v2 format — but we use v1 -b which prefixes a `## branch...ahead` line.
 *
 * We parse v1 porcelain with NUL termination.
 */
export function parseStatus(porcelain: string, branch: string | null): GitStatus {
  const staged: GitFileChange[] = [];
  const unstaged: GitFileChange[] = [];
  const untracked: string[] = [];

  // NUL-separated entries. Rename entries consume the following entry as oldPath.
  const parts = porcelain.split("\0").filter((p) => p.length > 0);

  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    // Branch header line (when --branch is passed without -z affecting it).
    if (entry.startsWith("## ")) continue;

    const x = entry[0]!; // staged column
    const y = entry[1]!; // unstaged column
    const rest = entry.slice(3); // skip "XY "

    if (x === "?" && y === "?") {
      untracked.push(rest);
      continue;
    }

    let pathName = rest;
    let oldPath: string | undefined;
    // Rename/copy: the old path is the NEXT NUL-separated token.
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      oldPath = parts[i + 1];
      i++; // consume it
    }

    if (x !== " " && x !== "?") {
      const status = CODE_MAP[x] ?? "modified";
      staged.push({ path: pathName, status, ...(oldPath ? { oldPath } : {}) });
    }
    if (y !== " " && y !== "?") {
      const status = CODE_MAP[y] ?? "modified";
      unstaged.push({ path: pathName, status, ...(oldPath ? { oldPath } : {}) });
    }
  }

  return {
    branch,
    staged,
    unstaged,
    untracked,
    clean: staged.length === 0 && unstaged.length === 0 && untracked.length === 0,
  };
}
