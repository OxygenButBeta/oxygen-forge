import { describe, it, expect } from "vitest";
import { spawnSafe } from "./spawn-safe.js";
import { runCommand } from "./run-command.js";
import { ProcSpawnError, ProcTimeoutError } from "./errors.js";
import { TaskRegistry } from "./registry.js";

const NODE = process.execPath;

describe("spawnSafe", () => {
  it("refuses .cmd/.bat wrappers synchronously", () => {
    expect(() => spawnSafe("npm.cmd", ["-v"])).toThrow(ProcSpawnError);
    expect(() => spawnSafe("C:\\tools\\foo.BAT", [])).toThrow(ProcSpawnError);
  });

  it("captures stdout from the real node executable", async () => {
    const r = await runCommand(NODE, ["-e", "process.stdout.write('hello')"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("hello");
  });

  it("passes long/multiline input via stdin", async () => {
    const payload = "line1\nline2\n" + "x".repeat(5000);
    const r = await runCommand(
      NODE,
      ["-e", "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(String(d.length)))"],
      { stdin: payload },
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(String(payload.length));
  });

  it("does not throw on nonzero exit; reports the code", async () => {
    const r = await runCommand(NODE, ["-e", "process.exit(3)"]);
    expect(r.code).toBe(3);
  });

  it("strips ELECTRON_RUN_AS_NODE when asked", async () => {
    const r = await runCommand(
      NODE,
      ["-e", "process.stdout.write(process.env.ELECTRON_RUN_AS_NODE ?? 'unset')"],
      { env: { ELECTRON_RUN_AS_NODE: "1" }, stripElectronRunAsNode: true },
    );
    expect(r.stdout).toBe("unset");
  });

  it("keeps env vars that are not stripped", async () => {
    const r = await runCommand(
      NODE,
      ["-e", "process.stdout.write(process.env.MY_VAR ?? 'unset')"],
      { env: { MY_VAR: "present" } },
    );
    expect(r.stdout).toBe("present");
  });

  it("times out and surfaces ProcTimeoutError", async () => {
    await expect(
      runCommand(NODE, ["-e", "setTimeout(()=>{}, 60000)"], { timeoutMs: 200 }),
    ).rejects.toBeInstanceOf(ProcTimeoutError);
  });

  it("aborts via AbortSignal and reports killed", async () => {
    const ac = new AbortController();
    const handle = spawnSafe(NODE, ["-e", "setTimeout(()=>{}, 60000)"], { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    const result = await handle.done;
    expect(result.killed).toBe(true);
  });

  it("streams stdout via async iterable", async () => {
    const handle = spawnSafe(NODE, ["-e", "process.stdout.write('a');process.stdout.write('b')"]);
    let collected = "";
    for await (const chunk of handle.stdout) {
      collected += chunk.toString();
    }
    await handle.done;
    expect(collected).toBe("ab");
  });
});

describe("TaskRegistry", () => {
  it("tracks a spawned task and removes it on exit", async () => {
    const reg = new TaskRegistry();
    const task = reg.spawn("quick", NODE, ["-e", "process.exit(0)"]);
    expect(reg.list()).toHaveLength(1);
    await task.handle.done;
    // allow the finally() microtask to run
    await new Promise((r) => setTimeout(r, 10));
    expect(reg.list()).toHaveLength(0);
  });

  it("kills a long-running task", async () => {
    const reg = new TaskRegistry();
    const task = reg.spawn("long", NODE, ["-e", "setTimeout(()=>{}, 60000)"]);
    expect(reg.list()).toHaveLength(1);
    await reg.kill(task.id);
    await new Promise((r) => setTimeout(r, 50));
    expect(reg.list()).toHaveLength(0);
  });
});
