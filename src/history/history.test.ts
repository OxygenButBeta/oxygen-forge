import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HistoryStore } from "./store.js";
import { SessionNotFoundError } from "./errors.js";

let dir: string;
let store: HistoryStore;
let clock: number;
const tick = () => ++clock;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oxygen-forge-history-"));
  store = new HistoryStore(join(dir, "history.db"));
  clock = 1_000;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("HistoryStore sessions", () => {
  it("creates and lists sessions, newest-updated first", () => {
    const a = store.createSession({ id: "a", title: "First" }, tick());
    const b = store.createSession({ id: "b", title: "Second" }, tick());
    expect(a.title).toBe("First");
    expect(a.messageCount).toBe(0);

    const list = store.listSessions();
    expect(list.map((s) => s.id)).toEqual(["b", "a"]); // b updated later
  });

  it("applies defaults and persists params", () => {
    const s = store.createSession(
      { id: "x", modelId: "meta/llama-3.3-70b-instruct", temperature: 0.9, reasoning: true },
      tick(),
    );
    expect(s.modelId).toBe("meta/llama-3.3-70b-instruct");
    expect(s.temperature).toBe(0.9);
    expect(s.reasoning).toBe(true);
    expect(s.maxTokens).toBe(4096); // default
  });

  it("renames and updates a session", () => {
    store.createSession({ id: "s" }, tick());
    const renamed = store.renameSession("s", "Renamed", tick());
    expect(renamed.title).toBe("Renamed");

    const patched = store.updateSession("s", { modelId: "deepseek-ai/deepseek-r1", reasoning: true }, tick());
    expect(patched.modelId).toBe("deepseek-ai/deepseek-r1");
    expect(patched.reasoning).toBe(true);
  });

  it("throws on missing session update", () => {
    expect(() => store.updateSession("nope", { title: "x" }, tick())).toThrow(SessionNotFoundError);
  });
});

describe("HistoryStore messages", () => {
  beforeEach(() => {
    store.createSession({ id: "s" }, tick());
  });

  it("appends messages and maintains the count", () => {
    store.appendMessage("s", { role: "user", content: "hi" }, tick());
    const m2 = store.appendMessage("s", { role: "assistant", content: "hello", reasoning: "thinking…" }, tick());

    expect(m2.id).toBeGreaterThan(0);
    expect(store.countMessages("s")).toBe(2);
    expect(store.getSession("s")!.messageCount).toBe(2);

    const all = store.getMessages("s");
    expect(all.map((m) => m.content)).toEqual(["hi", "hello"]);
    expect(all[1].reasoning).toBe("thinking…");
  });

  it("returns the recent tail with limit, ascending", () => {
    for (let i = 0; i < 10; i++) {
      store.appendMessage("s", { role: "user", content: `m${i}` }, tick());
    }
    const tail = store.getMessages("s", { limit: 3 });
    expect(tail.map((m) => m.content)).toEqual(["m7", "m8", "m9"]);
  });

  it("pages older messages with `before`", () => {
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push(store.appendMessage("s", { role: "user", content: `m${i}` }, tick()).id);
    }
    // Load the 2 messages older than the 4th message's id.
    const older = store.getMessages("s", { before: ids[3], limit: 2 });
    expect(older.map((m) => m.content)).toEqual(["m1", "m2"]);
  });

  it("cascades message deletion when a session is deleted", () => {
    store.appendMessage("s", { role: "user", content: "x" }, tick());
    store.deleteSession("s");
    expect(store.getSession("s")).toBeNull();
    // A fresh store on the same file should see no orphan messages.
    expect(store.getMessages("s")).toEqual([]);
  });

  it("updates message content (stream finalisation)", () => {
    const m = store.appendMessage("s", { role: "assistant", content: "par" }, tick());
    store.updateMessageContent(m.id, "partial → final", "final reasoning");
    const got = store.getMessages("s");
    expect(got[0].content).toBe("partial → final");
    expect(got[0].reasoning).toBe("final reasoning");
  });

  it("throws when appending to a missing session", () => {
    expect(() => store.appendMessage("ghost", { role: "user", content: "x" }, tick())).toThrow(
      SessionNotFoundError,
    );
  });
});
