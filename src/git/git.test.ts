import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Git } from "./git.js";
import { runCommand } from "../proc/index.js";
import { NotARepoError } from "./errors.js";

let dir: string;
let git: Git;

async function configIdentity(cwd: string) {
  await runCommand("git", ["config", "user.email", "test@example.com"], { cwd });
  await runCommand("git", ["config", "user.name", "Test User"], { cwd });
  await runCommand("git", ["config", "commit.gpgsign", "false"], { cwd });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "oxygen-forge-git-"));
  git = new Git({ cwd: dir });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Git", () => {
  it("reports non-repo before init and repo after", async () => {
    expect(await git.isRepo()).toBe(false);
    await git.init();
    expect(await git.isRepo()).toBe(true);
  });

  it("throws NotARepoError on status outside a repo", async () => {
    await expect(git.status()).rejects.toBeInstanceOf(NotARepoError);
  });

  it("reports untracked, staged, and committed state", async () => {
    await git.init();
    await configIdentity(dir);

    await writeFile(path.join(dir, "a.txt"), "hello\n");
    let st = await git.status();
    expect(st.untracked).toContain("a.txt");
    expect(st.clean).toBe(false);

    await git.add(["a.txt"]);
    st = await git.status();
    expect(st.staged.map((c) => c.path)).toContain("a.txt");

    const { hash } = await git.commit("initial commit");
    expect(hash).toMatch(/^[0-9a-f]{40}$/);

    st = await git.status();
    expect(st.clean).toBe(true);
  });

  it("returns the current branch", async () => {
    await git.init();
    await configIdentity(dir);
    await writeFile(path.join(dir, "a.txt"), "x");
    await git.add(["a.txt"]);
    await git.commit("init");
    const branch = await git.currentBranch();
    expect(branch).toBeTruthy();
  });

  it("produces a structured working-tree diff", async () => {
    await git.init();
    await configIdentity(dir);
    await writeFile(path.join(dir, "a.txt"), "one\ntwo\nthree\n");
    await git.add(["a.txt"]);
    await git.commit("init");

    await writeFile(path.join(dir, "a.txt"), "one\nTWO\nthree\n");
    const diffs = await git.diffParsed();
    expect(diffs).toHaveLength(1);
    const f = diffs[0]!;
    expect(f.newPath).toBe("a.txt");
    expect(f.hunks[0]!.lines.some((l) => l.type === "add" && l.content === "TWO")).toBe(true);
  });

  it("returns structured log", async () => {
    await git.init();
    await configIdentity(dir);
    await writeFile(path.join(dir, "a.txt"), "1");
    await git.add(["a.txt"]);
    await git.commit("first\n\nbody line");
    await writeFile(path.join(dir, "b.txt"), "2");
    await git.add(["b.txt"]);
    await git.commit("second");

    const log = await git.log({ maxCount: 10 });
    expect(log).toHaveLength(2);
    expect(log[0]!.subject).toBe("second");
    expect(log[1]!.subject).toBe("first");
    expect(log[1]!.body).toBe("body line");
    expect(log[0]!.email).toBe("test@example.com");
  });

  it("creates and checks out branches", async () => {
    await git.init();
    await configIdentity(dir);
    await writeFile(path.join(dir, "a.txt"), "1");
    await git.add(["a.txt"]);
    await git.commit("init");

    await git.createBranch("feature", { checkout: true });
    expect(await git.currentBranch()).toBe("feature");
    const branches = await git.branch();
    expect(branches).toContain("feature");
  });

  it("diffs staged changes", async () => {
    await git.init();
    await configIdentity(dir);
    await writeFile(path.join(dir, "a.txt"), "1\n");
    await git.add(["a.txt"]);
    await git.commit("init");

    await writeFile(path.join(dir, "a.txt"), "2\n");
    await git.add(["a.txt"]);
    const staged = await git.diffParsed({ staged: true });
    expect(staged).toHaveLength(1);
    expect(staged[0]!.hunks[0]!.lines.some((l) => l.type === "add" && l.content === "2")).toBe(true);
  });
});
