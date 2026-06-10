import { runCommand } from "../proc/index.js";
import { GitError, NotARepoError } from "./errors.js";
import { parseStatus } from "./parse-status.js";
import { parseLog, LOG_FORMAT } from "./parse-log.js";
import { parseUnifiedDiff } from "./parse-diff.js";
import type {
  GitStatus,
  GitCommit,
  GitFileChange,
  DiffOptions,
  LogOptions,
  FileDiff,
} from "./types.js";

export interface GitOptions {
  cwd: string;
  signal?: AbortSignal;
  /** Path to the git executable (default "git" — resolved on PATH). */
  gitPath?: string;
  /** Per-command timeout in ms. */
  timeoutMs?: number;
}

/**
 * Thin, typed wrapper over the git CLI using the safe-spawn layer.
 * Never uses interactive flags, never auto-pushes, never auto-commits unless
 * you call commit() explicitly.
 */
export class Git {
  private readonly cwd: string;
  private readonly gitPath: string;
  private readonly signal?: AbortSignal;
  private readonly timeoutMs?: number;

  constructor(opts: GitOptions) {
    this.cwd = opts.cwd;
    this.gitPath = opts.gitPath ?? "git";
    this.signal = opts.signal;
    this.timeoutMs = opts.timeoutMs;
  }

  /** Run a git subcommand, throwing GitError on nonzero exit. */
  private async run(args: string[]): Promise<string> {
    const r = await runCommand(this.gitPath, args, {
      cwd: this.cwd,
      signal: this.signal,
      timeoutMs: this.timeoutMs,
    });
    if (r.code !== 0) {
      throw new GitError(`git ${args.join(" ")} failed: ${r.stderr.trim()}`, args, r.code, r.stderr);
    }
    return r.stdout;
  }

  async isRepo(): Promise<boolean> {
    const r = await runCommand(this.gitPath, ["rev-parse", "--is-inside-work-tree"], {
      cwd: this.cwd,
      signal: this.signal,
      timeoutMs: this.timeoutMs,
    });
    return r.code === 0 && r.stdout.trim() === "true";
  }

  async init(): Promise<void> {
    await this.run(["init"]);
  }

  /** Current branch name, or null when detached HEAD. */
  async currentBranch(): Promise<string | null> {
    const out = (await this.run(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    return out === "HEAD" ? null : out;
  }

  async status(): Promise<GitStatus> {
    if (!(await this.isRepo())) throw new NotARepoError(this.cwd);
    const branch = await this.currentBranch().catch(() => null);
    const out = await this.run(["status", "--porcelain=v1", "-z"]);
    return parseStatus(out, branch);
  }

  /** Raw unified diff text. */
  async diff(opts: DiffOptions = {}): Promise<string> {
    const args = ["diff"];
    if (opts.staged) args.push("--cached");
    if (opts.from && opts.to) args.push(`${opts.from}..${opts.to}`);
    else if (opts.from) args.push(opts.from);
    if (opts.path) args.push("--", opts.path);
    return this.run(args);
  }

  /** Convenience: diff + parseUnifiedDiff into a structured model. */
  async diffParsed(opts: DiffOptions = {}): Promise<FileDiff[]> {
    return parseUnifiedDiff(await this.diff(opts));
  }

  async log(opts: LogOptions = {}): Promise<GitCommit[]> {
    const args = ["log", `--pretty=format:${LOG_FORMAT}`];
    if (opts.maxCount) args.push(`-n${opts.maxCount}`);
    if (opts.ref) args.push(opts.ref);
    if (opts.path) args.push("--", opts.path);
    return parseLog(await this.run(args));
  }

  async add(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    await this.run(["add", "--", ...paths]);
  }

  /** Unstage paths (move from index back to working tree). Empty = unstage all. */
  async reset(paths: string[] = []): Promise<void> {
    if (paths.length === 0) await this.run(["reset", "HEAD"]);
    else await this.run(["reset", "HEAD", "--", ...paths]);
  }

  /**
   * Discard working-tree changes for TRACKED files: unstage them, then restore
   * to HEAD. (Untracked files have no HEAD version — the caller deletes those
   * separately, e.g. via the workspace trash.) Destructive: the changes are lost.
   */
  async discard(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    // Unstage first so staged-but-then-discarded files also revert cleanly.
    await this.run(["reset", "HEAD", "--", ...paths]).catch(() => {});
    await this.run(["checkout", "HEAD", "--", ...paths]);
  }

  /**
   * Discard ALL working-tree changes to tracked files (reset --hard) AND remove
   * untracked files/dirs (clean -fd). Fully reverts the working tree to HEAD.
   */
  async discardAll(): Promise<void> {
    await this.run(["reset", "--hard", "HEAD"]);
    await this.run(["clean", "-fd"]);
  }

  /**
   * Unified diff for a single untracked file (git diff ignores untracked).
   * Uses `--no-index` against /dev/null so a new file shows as all-added.
   * Returns '' if the path isn't readable.
   */
  async diffUntracked(path: string): Promise<string> {
    // --no-index exits 1 when files differ, which is the normal case here, so we
    // bypass run()'s nonzero-throw and just take stdout.
    const r = await runCommand(
      this.gitPath,
      ["diff", "--no-index", "--", "/dev/null", path],
      { cwd: this.cwd, signal: this.signal, timeoutMs: this.timeoutMs },
    );
    return r.stdout;
  }

  async commit(message: string, opts: { allowEmpty?: boolean } = {}): Promise<{ hash: string }> {
    const args = ["commit", "-m", message];
    if (opts.allowEmpty) args.push("--allow-empty");
    await this.run(args);
    const hash = (await this.run(["rev-parse", "HEAD"])).trim();
    return { hash };
  }

  /** List local branch names. */
  async branch(): Promise<string[]> {
    const out = await this.run(["branch", "--format=%(refname:short)"]);
    return out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  }

  async createBranch(name: string, opts: { checkout?: boolean } = {}): Promise<void> {
    if (opts.checkout) await this.run(["checkout", "-b", name]);
    else await this.run(["branch", name]);
  }

  async checkout(ref: string): Promise<void> {
    await this.run(["checkout", ref]);
  }

  /**
   * The fetch URL of a remote (default "origin"), or null if it has none.
   * Used to build a "open on GitHub" link and to tell whether push is possible.
   */
  async getRemoteUrl(remote = "origin"): Promise<string | null> {
    const r = await runCommand(this.gitPath, ["remote", "get-url", remote], {
      cwd: this.cwd,
      signal: this.signal,
      timeoutMs: this.timeoutMs,
    });
    if (r.code !== 0) return null;
    const url = r.stdout.trim();
    return url.length > 0 ? url : null;
  }

  /**
   * Upstream tracking info for the current branch: the upstream ref (e.g.
   * "origin/main") and how many commits the local branch is ahead/behind. All
   * null/zero when there is no upstream configured.
   */
  async upstreamStatus(): Promise<{ upstream: string | null; ahead: number; behind: number }> {
    const up = await runCommand(
      this.gitPath,
      ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
      { cwd: this.cwd, signal: this.signal, timeoutMs: this.timeoutMs },
    );
    if (up.code !== 0) return { upstream: null, ahead: 0, behind: 0 };
    const upstream = up.stdout.trim();
    // "<behind>\t<ahead>" — left=upstream-only (behind), right=HEAD-only (ahead).
    const counts = await runCommand(
      this.gitPath,
      ["rev-list", "--left-right", "--count", `${upstream}...HEAD`],
      { cwd: this.cwd, signal: this.signal, timeoutMs: this.timeoutMs },
    );
    if (counts.code !== 0) return { upstream, ahead: 0, behind: 0 };
    const [behind, ahead] = counts.stdout.trim().split(/\s+/).map((n) => parseInt(n, 10) || 0);
    return { upstream, ahead: ahead ?? 0, behind: behind ?? 0 };
  }

  /**
   * Push the current branch. With no upstream set, publishes the branch and sets
   * it to track the remote (default "origin"). Never force-pushes. Throws
   * GitError on rejection (e.g. non-fast-forward) so the caller can surface it.
   */
  async push(opts: { remote?: string; setUpstream?: boolean; branch?: string } = {}): Promise<void> {
    const remote = opts.remote ?? "origin";
    const args = ["push"];
    if (opts.setUpstream) {
      const branch = opts.branch ?? (await this.currentBranch());
      if (!branch) throw new GitError("cannot push from a detached HEAD", ["push"], 1, "");
      args.push("--set-upstream", remote, branch);
    }
    await this.run(args);
  }

  /** Fetch refs from a remote (default "origin"). */
  async fetch(remote = "origin"): Promise<void> {
    await this.run(["fetch", remote]);
  }

  /**
   * Full detail for a single commit: its metadata plus the structured diff of
   * what it changed (against its first parent). Used to render a commit in a
   * history view. The diff uses the same unified-diff parser as working-tree
   * diffs, so the renderer is shared.
   */
  async showCommit(hash: string): Promise<{ commit: GitCommit; files: FileDiff[] }> {
    const meta = await this.log({ ref: hash, maxCount: 1 });
    const commit = meta[0];
    if (!commit) throw new GitError(`commit not found: ${hash}`, ["show", hash], 1, "");
    // diff of this commit vs its first parent. For the root commit (no parent),
    // fall back to the full tree as additions.
    const raw = await this.run([
      "diff",
      "--no-color",
      `${hash}^!`,
      // `^!` means "this commit vs its parent(s)"; git expands it correctly and
      // degrades to the root-tree diff when there is no parent.
    ]).catch(async () => {
      // Root commit (no parent): diff against the empty tree.
      const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
      return this.run(["diff", "--no-color", EMPTY_TREE, hash]);
    });
    return { commit, files: parseUnifiedDiff(raw) };
  }

  /**
   * Lightweight commit summary: metadata + the list of changed files with their
   * status (no diff bodies). Fast even for huge commits, so a history UI can show
   * the file list immediately and fetch each file's diff on demand.
   */
  async commitSummary(
    hash: string,
  ): Promise<{ commit: GitCommit; files: GitFileChange[] }> {
    const meta = await this.log({ ref: hash, maxCount: 1 });
    const commit = meta[0];
    if (!commit) throw new GitError(`commit not found: ${hash}`, ["show", hash], 1, "");
    // --name-status against the first parent (or empty tree for the root commit).
    const out = await this.run([
      "show",
      "--no-color",
      "--name-status",
      "--format=",
      "-M",
      hash,
    ]).catch(() => "");
    const files: GitFileChange[] = [];
    for (const line of out.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      const parts = t.split("\t");
      const code = parts[0]?.[0];
      const p1 = parts[1] ?? "";
      const p2 = parts[2] ?? p1;
      if (!p1) continue;
      if (code === "A") files.push({ path: p1, status: "added" });
      else if (code === "M") files.push({ path: p1, status: "modified" });
      else if (code === "D") files.push({ path: p1, status: "deleted" });
      else if (code === "R") files.push({ path: p2, status: "renamed", oldPath: p1 });
      else if (code === "C") files.push({ path: p2, status: "copied", oldPath: p1 });
      else files.push({ path: p1, status: "modified" });
    }
    return { commit, files };
  }

  /** The structured diff of ONE file within a commit (vs its first parent). */
  async commitFileDiff(hash: string, filePath: string): Promise<FileDiff[]> {
    const raw = await this.run([
      "diff",
      "--no-color",
      `${hash}^!`,
      "--",
      filePath,
    ]).catch(async () => {
      const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
      return this.run(["diff", "--no-color", EMPTY_TREE, hash, "--", filePath]).catch(() => "");
    });
    return parseUnifiedDiff(raw);
  }
}
