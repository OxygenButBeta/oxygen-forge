import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Agent, type AgentModel } from "./agent.js";
import { ToolRegistry } from "./registry.js";
import { validate } from "./schema.js";
import { parseLooseJson, textProtocolExtractor, autoExtractor } from "./extractors/index.js";
import { Workspace } from "../fs/index.js";
import type { ChatResult } from "../nim/index.js";
import type { NativeToolCall } from "./types.js";

describe("schema validate", () => {
  const schema = {
    type: "object" as const,
    properties: {
      path: { type: "string" as const },
      count: { type: "integer" as const },
      mode: { enum: ["a", "b"] },
    },
    required: ["path"],
  };

  it("accepts valid objects", () => {
    expect(validate({ path: "x", count: 2, mode: "a" }, schema).valid).toBe(true);
  });
  it("rejects missing required", () => {
    const r = validate({ count: 1 }, schema);
    expect(r.valid).toBe(false);
    expect(r.issues.some((i) => i.includes("path"))).toBe(true);
  });
  it("rejects wrong types", () => {
    expect(validate({ path: 1 }, schema).valid).toBe(false);
    expect(validate({ path: "x", count: 1.5 }, schema).valid).toBe(false);
  });
  it("enforces enum", () => {
    expect(validate({ path: "x", mode: "z" }, schema).valid).toBe(false);
  });
});

describe("parseLooseJson", () => {
  it("parses clean json", () => {
    expect(parseLooseJson('{"a":1}')).toEqual({ a: 1 });
  });
  it("strips code fences", () => {
    expect(parseLooseJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  it("tolerates trailing commas", () => {
    expect(parseLooseJson('{"a":1,}')).toEqual({ a: 1 });
  });
  it("extracts json from surrounding prose", () => {
    expect(parseLooseJson('Sure! {"a":1} done')).toEqual({ a: 1 });
  });
  it("normalizes smart quotes", () => {
    expect(parseLooseJson("{“a”:1}")).toEqual({ a: 1 });
  });
});

describe("textProtocolExtractor", () => {
  it("extracts a tool call", () => {
    const out = `I'll write it.\n<tool_call>\n{"name":"write","params":{"path":"a.txt"}}\n</tool_call>`;
    const r = textProtocolExtractor.extract(out);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.name).toBe("write");
    expect((r.calls[0]!.params as any).path).toBe("a.txt");
    expect(r.text).toBe("I'll write it.");
  });
  it("handles a missing closing tag at EOF", () => {
    const out = `<tool_call>\n{"name":"x","params":{}}`;
    expect(textProtocolExtractor.extract(out).calls).toHaveLength(1);
  });
  it("extracts done", () => {
    const r = textProtocolExtractor.extract("<done>all finished</done>");
    expect(r.done).toBe("all finished");
  });
  it("handles multiple tool calls", () => {
    const out = `<tool_call>{"name":"a","params":{}}</tool_call><tool_call>{"name":"b","params":{}}</tool_call>`;
    expect(textProtocolExtractor.extract(out).calls.map((c) => c.name)).toEqual(["a", "b"]);
  });
});

describe("autoExtractor", () => {
  it("prefers native tool calls when present", () => {
    const native: NativeToolCall[] = [
      { id: "n1", function: { name: "foo", arguments: '{"x":1}' } },
    ];
    const r = autoExtractor.extract("ignored", native);
    expect(r.calls[0]!.name).toBe("foo");
    expect((r.calls[0]!.params as any).x).toBe(1);
  });
  it("falls back to text protocol when no native calls", () => {
    const r = autoExtractor.extract('<tool_call>{"name":"bar","params":{}}</tool_call>');
    expect(r.calls[0]!.name).toBe("bar");
  });
});

// --- full loop with a scripted stub model ---

let dir: string;
let ws: Workspace;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "oxygen-forge-agent-"));
  ws = new Workspace(dir);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A model that replays a scripted sequence of responses, ignoring input. */
function scriptedModel(responses: string[]): AgentModel {
  let i = 0;
  return {
    async chat(): Promise<ChatResult & { toolCalls?: NativeToolCall[] }> {
      const content = responses[Math.min(i, responses.length - 1)]!;
      i++;
      return { content, reasoning: "", finishReason: "stop", model: "stub" };
    },
  };
}

describe("Agent loop", () => {
  function buildRegistry(): ToolRegistry {
    const reg = new ToolRegistry();
    reg.register({
      name: "write_file",
      description: "Write a file in the workspace",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
      },
      handler: async (params: { path: string; content: string }, ctx) => {
        await ctx.workspace!.write(params.path, params.content);
        return { written: params.path };
      },
    });
    return reg;
  }

  it("executes a tool call then completes", async () => {
    const model = scriptedModel([
      `<tool_call>{"name":"write_file","params":{"path":"hello.txt","content":"hi there"}}</tool_call>`,
      `<done>Created hello.txt</done>`,
    ]);
    const agent = new Agent({
      client: model,
      model: "stub",
      systemPrompt: "You write files.",
      registry: buildRegistry(),
      workspace: ws,
      extract: "text-protocol",
    });

    const events: string[] = [];
    for await (const ev of agent.runStream("create hello.txt")) {
      events.push(ev.type);
    }

    expect(events).toContain("tool-call");
    expect(events).toContain("tool-result");
    expect(events).toContain("done");
    expect(await ws.read("hello.txt")).toBe("hi there");
  });

  it("returns a done event from run()", async () => {
    const model = scriptedModel([`<done>nothing to do</done>`]);
    const agent = new Agent({
      client: model,
      model: "stub",
      systemPrompt: "x",
      registry: buildRegistry(),
      workspace: ws,
      extract: "text-protocol",
    });
    const done = await agent.run("noop");
    expect(done.reason).toBe("model-signaled-done");
    expect(done.finalText).toBe("nothing to do");
  });

  it("reports a tool error for invalid params and continues", async () => {
    const model = scriptedModel([
      `<tool_call>{"name":"write_file","params":{"path":"a.txt"}}</tool_call>`, // missing content
      `<done>gave up on that</done>`,
    ]);
    const agent = new Agent({
      client: model,
      model: "stub",
      systemPrompt: "x",
      registry: buildRegistry(),
      workspace: ws,
      extract: "text-protocol",
    });
    const events: { type: string }[] = [];
    for await (const ev of agent.runStream("go")) events.push(ev);
    expect(events.some((e) => e.type === "tool-error")).toBe(true);
    expect(events.some((e) => e.type === "done")).toBe(true);
  });

  it("stops at max-steps", async () => {
    // Model never signals done and never calls a valid tool → loops to the cap.
    const model = scriptedModel([
      `<tool_call>{"name":"write_file","params":{"path":"a.txt","content":"x"}}</tool_call>`,
    ]);
    const agent = new Agent({
      client: model,
      model: "stub",
      systemPrompt: "x",
      registry: buildRegistry(),
      workspace: ws,
      extract: "text-protocol",
      maxSteps: 3,
    });
    const done = await agent.run("loop");
    expect(done.reason).toBe("max-steps");
  });

  it("unknown tool produces a tool-error", async () => {
    const model = scriptedModel([
      `<tool_call>{"name":"does_not_exist","params":{}}</tool_call>`,
      `<done>ok</done>`,
    ]);
    const agent = new Agent({
      client: model,
      model: "stub",
      systemPrompt: "x",
      registry: buildRegistry(),
      workspace: ws,
      extract: "text-protocol",
    });
    const events: { type: string }[] = [];
    for await (const ev of agent.runStream("go")) events.push(ev);
    expect(events.some((e) => e.type === "tool-error")).toBe(true);
  });
});
