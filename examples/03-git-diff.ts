/**
 * Example (c): Get a structured git diff and pretty-print it.
 *
 * Run:  npx tsx examples/03-git-diff.ts [path-to-repo]
 *
 * Creates a throwaway repo with a change if no repo path is given, then renders
 * the parsed diff model with line numbers and +/- coloring.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Git, type FileDiff } from "../src/git/index.js";
import { runCommand } from "../src/proc/index.js";

async function makeDemoRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "oxygen-forge-gitdemo-"));
  const git = new Git({ cwd: dir });
  await git.init();
  await runCommand("git", ["config", "user.email", "demo@example.com"], { cwd: dir });
  await runCommand("git", ["config", "user.name", "Demo"], { cwd: dir });
  await writeFile(path.join(dir, "app.ts"), "function add(a, b) {\n  return a + b;\n}\n");
  await git.add(["app.ts"]);
  await git.commit("initial");
  await writeFile(
    path.join(dir, "app.ts"),
    "function add(a: number, b: number): number {\n  return a + b;\n}\n",
  );
  return dir;
}

const repo = process.argv[2] ?? (await makeDemoRepo());
const git = new Git({ cwd: repo });

if (!(await git.isRepo())) {
  console.error(`${repo} is not a git repository.`);
  process.exit(1);
}

const branch = await git.currentBranch();
console.log(`Repo: ${repo}`);
console.log(`Branch: ${branch ?? "(detached)"}\n`);

const files: FileDiff[] = await git.diffParsed();
if (files.length === 0) {
  console.log("No working-tree changes.");
  process.exit(0);
}

for (const f of files) {
  const tag =
    f.status === "added" ? "A" : f.status === "deleted" ? "D" : f.status === "renamed" ? "R" : "M";
  console.log(`\x1b[1m${tag}  ${f.newPath}\x1b[0m${f.binary ? "  (binary)" : ""}`);
  if (f.status === "renamed") console.log(`   renamed from ${f.oldPath}`);

  for (const hunk of f.hunks) {
    console.log(`\x1b[36m@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\x1b[0m`);
    for (const line of hunk.lines) {
      if (line.type === "add") {
        console.log(`\x1b[32m+ ${String(line.newLineNo).padStart(4)} ${line.content}\x1b[0m`);
      } else if (line.type === "del") {
        console.log(`\x1b[31m- ${String(line.oldLineNo).padStart(4)} ${line.content}\x1b[0m`);
      } else {
        console.log(`  ${String(line.newLineNo).padStart(4)} ${line.content}`);
      }
    }
  }
  console.log();
}
