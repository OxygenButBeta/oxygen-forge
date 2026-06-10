# `oxygen-forge/git`

A thin, typed wrapper over the git CLI built on `oxygen-forge/proc`'s safe-spawn layer. Never uses interactive flags. Never auto-pushes or auto-commits — you call `commit()` explicitly.

## Usage

```ts
import { Git } from "oxygen-forge/git";

const git = new Git({ cwd: "/path/to/repo" });

if (!(await git.isRepo())) await git.init();

const status = await git.status();
// { branch, staged: [...], unstaged: [...], untracked: [...], clean }

const log = await git.log({ maxCount: 20 }); // structured commits, multiline bodies intact

await git.add(["src/index.ts"]);
await git.commit("feat: add index");

await git.createBranch("feature/x", { checkout: true });
```

## The diff model (the diff-centric centerpiece)

```ts
const files = await git.diffParsed();           // working tree
const staged = await git.diffParsed({ staged: true });
const ranged = await git.diffParsed({ from: "main", to: "HEAD" });
const onefile = await git.diffParsed({ path: "src/a.ts" });
```

Each `FileDiff` has `{ oldPath, newPath, status, binary, hunks }`, and every hunk's lines carry resolved `oldLineNo` / `newLineNo` so you can render or apply selectively:

```ts
import { parseUnifiedDiff } from "oxygen-forge/git";

const files = parseUnifiedDiff(rawDiffText);
for (const f of files) {
  for (const hunk of f.hunks) {
    for (const line of hunk.lines) {
      // line.type: "context" | "add" | "del"
      // line.oldLineNo / line.newLineNo
    }
  }
}
```

`parseUnifiedDiff` handles added/deleted/renamed files, binary markers, and multi-hunk multi-file diffs. It's a pure function — feed it any unified diff, not just `git`'s.
