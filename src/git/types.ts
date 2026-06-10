export type ChangeStatus = "added" | "modified" | "deleted" | "renamed" | "copied";

export interface GitFileChange {
  path: string;
  status: ChangeStatus;
  /** Present for renames/copies. */
  oldPath?: string;
}

export interface GitStatus {
  branch: string | null;
  staged: GitFileChange[];
  unstaged: GitFileChange[];
  untracked: string[];
  clean: boolean;
}

export interface DiffOptions {
  /** Diff the index against HEAD (--cached). */
  staged?: boolean;
  /** Diff between two refs. */
  from?: string;
  to?: string;
  /** Restrict to a single path. */
  path?: string;
}

export interface LogOptions {
  maxCount?: number;
  ref?: string;
  path?: string;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  /** ISO-8601 author date. */
  date: string;
  subject: string;
  body: string;
}

// --- structured unified diff model ---

export type DiffFileStatus = "added" | "deleted" | "modified" | "renamed";

export interface DiffLine {
  type: "context" | "add" | "del";
  content: string;
  /** Line number in the old file (absent for added lines). */
  oldLineNo?: number;
  /** Line number in the new file (absent for deleted lines). */
  newLineNo?: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Trailing section heading after the @@ … @@ marker, if any. */
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  oldPath: string;
  newPath: string;
  status: DiffFileStatus;
  binary: boolean;
  hunks: DiffHunk[];
}
