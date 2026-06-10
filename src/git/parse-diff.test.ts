import { describe, it, expect } from "vitest";
import { parseUnifiedDiff } from "./parse-diff.js";

describe("parseUnifiedDiff", () => {
  it("parses a simple modification with correct line numbers", () => {
    const diff = `diff --git a/foo.txt b/foo.txt
index e69de29..d95f3ad 100644
--- a/foo.txt
+++ b/foo.txt
@@ -1,3 +1,3 @@
 line one
-line two
+line two changed
 line three
`;
    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(1);
    const f = files[0]!;
    expect(f.oldPath).toBe("foo.txt");
    expect(f.newPath).toBe("foo.txt");
    expect(f.status).toBe("modified");
    expect(f.hunks).toHaveLength(1);

    const h = f.hunks[0]!;
    expect(h.oldStart).toBe(1);
    expect(h.newStart).toBe(1);
    const del = h.lines.find((l) => l.type === "del")!;
    const add = h.lines.find((l) => l.type === "add")!;
    expect(del.content).toBe("line two");
    expect(del.oldLineNo).toBe(2);
    expect(add.content).toBe("line two changed");
    expect(add.newLineNo).toBe(2);
  });

  it("detects added files", () => {
    const diff = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3b18e51
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
`;
    const f = parseUnifiedDiff(diff)[0]!;
    expect(f.status).toBe("added");
    expect(f.newPath).toBe("new.txt");
    expect(f.hunks[0]!.lines.every((l) => l.type === "add")).toBe(true);
  });

  it("detects deleted files", () => {
    const diff = `diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 3b18e51..0000000
--- a/gone.txt
+++ /dev/null
@@ -1,1 +0,0 @@
-bye
`;
    const f = parseUnifiedDiff(diff)[0]!;
    expect(f.status).toBe("deleted");
    expect(f.oldPath).toBe("gone.txt");
  });

  it("detects renames", () => {
    const diff = `diff --git a/old.txt b/new.txt
similarity index 100%
rename from old.txt
rename to new.txt
`;
    const f = parseUnifiedDiff(diff)[0]!;
    expect(f.status).toBe("renamed");
    expect(f.oldPath).toBe("old.txt");
    expect(f.newPath).toBe("new.txt");
  });

  it("flags binary files", () => {
    const diff = `diff --git a/img.png b/img.png
index 1234..5678 100644
Binary files a/img.png and b/img.png differ
`;
    const f = parseUnifiedDiff(diff)[0]!;
    expect(f.binary).toBe(true);
  });

  it("parses multi-file diffs", () => {
    const diff = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-a
+A
diff --git a/b.txt b/b.txt
--- a/b.txt
+++ b/b.txt
@@ -1 +1 @@
-b
+B
`;
    const files = parseUnifiedDiff(diff);
    expect(files.map((f) => f.newPath)).toEqual(["a.txt", "b.txt"]);
  });

  it("handles multiple hunks in one file", () => {
    const diff = `diff --git a/m.txt b/m.txt
--- a/m.txt
+++ b/m.txt
@@ -1,2 +1,2 @@
-a
+A
 b
@@ -10,2 +10,2 @@
-x
+X
 y
`;
    const f = parseUnifiedDiff(diff)[0]!;
    expect(f.hunks).toHaveLength(2);
    expect(f.hunks[1]!.oldStart).toBe(10);
  });
});
