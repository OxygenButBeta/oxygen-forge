export { Git, type GitOptions } from "./git.js";
export { parseUnifiedDiff } from "./parse-diff.js";
export { parseStatus } from "./parse-status.js";
export { parseLog, LOG_FORMAT } from "./parse-log.js";
export { GitError, NotARepoError } from "./errors.js";
export type {
  GitStatus,
  GitFileChange,
  ChangeStatus,
  DiffOptions,
  LogOptions,
  GitCommit,
  FileDiff,
  DiffHunk,
  DiffLine,
  DiffFileStatus,
} from "./types.js";
