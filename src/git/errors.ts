/** A git command exited nonzero. Carries the exit code and stderr. */
export class GitError extends Error {
  readonly code: number | null;
  readonly stderr: string;
  readonly args: string[];
  constructor(message: string, args: string[], code: number | null, stderr: string) {
    super(message);
    this.name = "GitError";
    this.args = args;
    this.code = code;
    this.stderr = stderr;
  }
}

/** A git operation was attempted on a directory that isn't a git repo. */
export class NotARepoError extends GitError {
  constructor(cwd: string) {
    super(`Not a git repository: ${cwd}`, [], null, "");
    this.name = "NotARepoError";
  }
}
