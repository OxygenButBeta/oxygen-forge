import type { FileDiff, DiffHunk, DiffLine, DiffFileStatus } from "./types.js";

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/**
 * Parse `git diff` output into a structured, per-file, per-hunk model that an
 * app can render or apply selectively. Handles multi-file diffs, added/deleted/
 * renamed files, and binary markers.
 */
export function parseUnifiedDiff(diffText: string): FileDiff[] {
  const lines = diffText.split("\n");
  const files: FileDiff[] = [];
  let current: FileDiff | null = null;
  let hunk: DiffHunk | null = null;
  let oldLineNo = 0;
  let newLineNo = 0;

  const pushFile = () => {
    if (current) {
      if (hunk) current.hunks.push(hunk);
      files.push(current);
    }
    hunk = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    if (line.startsWith("diff --git ")) {
      pushFile();
      const paths = parseDiffGitHeader(line);
      current = {
        oldPath: paths.oldPath,
        newPath: paths.newPath,
        status: "modified",
        binary: false,
        hunks: [],
      };
      continue;
    }

    if (!current) continue; // preamble before first file

    if (line.startsWith("new file mode")) {
      current.status = "added";
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      current.status = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.oldPath = line.slice("rename from ".length);
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.status = "renamed";
      current.newPath = line.slice("rename to ".length);
      continue;
    }
    if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) {
      current.binary = true;
      continue;
    }
    if (line.startsWith("--- ")) {
      const p = stripDiffPathPrefix(line.slice(4));
      if (p !== null) current.oldPath = p;
      continue;
    }
    if (line.startsWith("+++ ")) {
      const p = stripDiffPathPrefix(line.slice(4));
      if (p !== null) current.newPath = p;
      continue;
    }

    const hunkMatch = HUNK_RE.exec(line);
    if (hunkMatch) {
      if (hunk) current.hunks.push(hunk);
      const oldStart = Number.parseInt(hunkMatch[1]!, 10);
      const oldLines = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3]!, 10);
      const newLines = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;
      hunk = {
        oldStart,
        oldLines,
        newStart,
        newLines,
        header: (hunkMatch[5] ?? "").trim(),
        lines: [],
      };
      oldLineNo = oldStart;
      newLineNo = newStart;
      continue;
    }

    if (!hunk) continue;

    // "\ No newline at end of file" — metadata, not a content line.
    if (line.startsWith("\\")) continue;

    const marker = line[0];
    const content = line.slice(1);
    if (marker === "+") {
      hunk.lines.push({ type: "add", content, newLineNo });
      newLineNo++;
    } else if (marker === "-") {
      hunk.lines.push({ type: "del", content, oldLineNo });
      oldLineNo++;
    } else if (marker === " ") {
      hunk.lines.push({ type: "context", content, oldLineNo, newLineNo });
      oldLineNo++;
      newLineNo++;
    }
    // an empty trailing line or unknown marker is ignored
  }

  pushFile();
  // normalize status: if both paths exist and unchanged, leave modified.
  for (const f of files) {
    reconcileStatus(f);
  }
  return files;
}

function reconcileStatus(f: FileDiff): void {
  if (f.status === "added") f.oldPath = f.newPath;
  if (f.status === "deleted") f.newPath = f.oldPath;
}

/** Parse `diff --git a/foo b/bar`, tolerating spaces via the a/ b/ prefixes. */
function parseDiffGitHeader(line: string): { oldPath: string; newPath: string } {
  const rest = line.slice("diff --git ".length);
  // Common case: "a/path b/path". Split on " b/" which is unambiguous.
  const bIdx = rest.indexOf(" b/");
  if (bIdx !== -1) {
    const oldPath = stripDiffPathPrefix(rest.slice(0, bIdx)) ?? rest.slice(0, bIdx);
    const newPath = stripDiffPathPrefix(rest.slice(bIdx + 1)) ?? rest.slice(bIdx + 1);
    return { oldPath, newPath };
  }
  // Fallback: split in half on the middle space.
  const mid = rest.indexOf(" ");
  const oldPath = stripDiffPathPrefix(rest.slice(0, mid)) ?? rest.slice(0, mid);
  const newPath = stripDiffPathPrefix(rest.slice(mid + 1)) ?? rest.slice(mid + 1);
  return { oldPath, newPath };
}

/** Strip the a/ or b/ prefix; return null for /dev/null. */
function stripDiffPathPrefix(p: string): string | null {
  let s = p.trim();
  // drop a trailing tab + timestamp that some diff variants append
  const tab = s.indexOf("\t");
  if (tab !== -1) s = s.slice(0, tab);
  if (s === "/dev/null") return null;
  if (s.startsWith("a/") || s.startsWith("b/")) return s.slice(2);
  return s;
}
