import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Workspace } from "./workspace.js";
import { PathEscapeError, EditNotFoundError, EditAmbiguousError } from "./errors.js";
import { detectBinary, readTextSafeFromBuffer } from "./read-safe.js";

let dir: string;
let ws: Workspace;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "oxygen-forge-fs-"));
  ws = new Workspace(dir);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Workspace path safety", () => {
  it("rejects parent traversal", () => {
    expect(() => ws.resolve("../escape.txt")).toThrow(PathEscapeError);
    expect(() => ws.resolve("a/b/../../../escape.txt")).toThrow(PathEscapeError);
  });

  it("rejects absolute paths outside root", () => {
    const outside = process.platform === "win32" ? "C:\\Windows\\system32" : "/etc/passwd";
    expect(() => ws.resolve(outside)).toThrow(PathEscapeError);
  });

  it("allows nested paths inside root", () => {
    const abs = ws.resolve("a/b/c.txt");
    expect(abs.startsWith(ws.root)).toBe(true);
  });
});

describe("Workspace read/write/edit", () => {
  it("writes and reads, creating dirs", async () => {
    await ws.write("nested/deep/file.txt", "hi");
    expect(await ws.read("nested/deep/file.txt")).toBe("hi");
    expect(await ws.exists("nested/deep/file.txt")).toBe(true);
  });

  it("appends", async () => {
    await ws.write("a.txt", "one");
    await ws.append("a.txt", "two");
    expect(await ws.read("a.txt")).toBe("onetwo");
  });

  it("edits a unique occurrence", async () => {
    await ws.write("a.txt", "hello world");
    const r = await ws.edit("a.txt", "world", "there");
    expect(r.replacements).toBe(1);
    expect(await ws.read("a.txt")).toBe("hello there");
  });

  it("throws when old string not found", async () => {
    await ws.write("a.txt", "hello");
    await expect(ws.edit("a.txt", "nope", "x")).rejects.toBeInstanceOf(EditNotFoundError);
  });

  it("throws on ambiguous edit without replaceAll", async () => {
    await ws.write("a.txt", "x x x");
    await expect(ws.edit("a.txt", "x", "y")).rejects.toBeInstanceOf(EditAmbiguousError);
  });

  it("replaceAll edits every occurrence", async () => {
    await ws.write("a.txt", "x x x");
    const r = await ws.edit("a.txt", "x", "y", { replaceAll: true });
    expect(r.replacements).toBe(3);
    expect(await ws.read("a.txt")).toBe("y y y");
  });

  it("deletes files and dirs", async () => {
    await ws.write("a.txt", "1");
    await ws.delete("a.txt");
    expect(await ws.exists("a.txt")).toBe(false);
    await ws.write("d/b.txt", "1");
    await ws.delete("d", { recursive: true });
    expect(await ws.exists("d")).toBe(false);
  });

  it("stats a file", async () => {
    await ws.write("a.txt", "12345");
    const s = await ws.stat("a.txt");
    expect(s.size).toBe(5);
    expect(s.isDir).toBe(false);
  });
});

describe("tree", () => {
  it("lists structured tree and honors default ignores", async () => {
    await ws.write("src/a.ts", "1");
    await ws.write("src/b.ts", "2");
    await mkdir(path.join(dir, "node_modules", "pkg"), { recursive: true });
    await writeFile(path.join(dir, "node_modules", "pkg", "index.js"), "x");

    const tree = await ws.tree({ includeSizes: true });
    const names = (tree.children ?? []).map((c) => c.name);
    expect(names).toContain("src");
    expect(names).not.toContain("node_modules");

    const src = tree.children!.find((c) => c.name === "src")!;
    expect(src.children!.map((c) => c.name).sort()).toEqual(["a.ts", "b.ts"]);
    expect(src.children![0]!.size).toBeGreaterThan(0);
  });

  it("honors .gitignore", async () => {
    await ws.write(".gitignore", "secret.txt\n");
    await ws.write("secret.txt", "x");
    await ws.write("public.txt", "x");
    const tree = await ws.tree();
    const names = (tree.children ?? []).map((c) => c.name);
    expect(names).toContain("public.txt");
    expect(names).not.toContain("secret.txt");
  });

  it("respects maxDepth", async () => {
    await ws.write("a/b/c/d.txt", "x");
    const tree = await ws.tree({ maxDepth: 1 });
    const a = tree.children!.find((c) => c.name === "a")!;
    expect(a.children).toEqual([]); // depth limit reached, not descended
  });
});

describe("readTextSafe / binary detection", () => {
  it("detects NUL bytes as binary", () => {
    const buf = Buffer.from([0x68, 0x00, 0x69]);
    expect(detectBinary(buf).binary).toBe(true);
  });

  it("treats normal text as text", () => {
    expect(detectBinary(Buffer.from("hello\nworld")).binary).toBe(false);
  });

  it("returns a binary marker, not bytes", async () => {
    await ws.write("img.bin", Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const r = await ws.readTextSafe("img.bin");
    expect(r.kind).toBe("binary");
  });

  it("truncates at maxBytes", () => {
    const r = readTextSafeFromBuffer(Buffer.from("abcdef"), { maxBytes: 3 });
    expect(r.kind).toBe("text");
    if (r.kind === "text") {
      expect(r.content).toBe("abc");
      expect(r.truncated).toBe(true);
      expect(r.bytes).toBe(6);
    }
  });
});

describe("watch", () => {
  it("emits a debounced batch on change", async () => {
    const watcher = ws.watch({ debounceMs: 50 });
    const events: string[] = [];
    watcher.onChange((batch) => batch.forEach((e) => events.push(`${e.type}:${e.path}`)));

    // small delay to let chokidar settle before writing
    await new Promise((r) => setTimeout(r, 200));
    await ws.write("watched.txt", "hi");
    await new Promise((r) => setTimeout(r, 400));

    await watcher.close();
    expect(events.some((e) => e.includes("watched.txt"))).toBe(true);
  });
});
