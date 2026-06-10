/**
 * Example (b): Run the agent-loop to create and edit a file in a sandbox.
 *
 * Run:  NVIDIA_API_KEY=nvapi-... npx tsx examples/02-agent-edit-file.ts
 *
 * Demonstrates: ToolRegistry, a Workspace sandbox, the event stream, and the
 * text-protocol extractor (robust across NIM models).
 *
 * If NVIDIA_API_KEY is not set, it runs against a tiny scripted stub model so
 * you can still see the loop and the resulting files.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Agent, ToolRegistry, type AgentModel } from "../src/agent/index.js";
import { Workspace } from "../src/fs/index.js";
import { NimClient } from "../src/nim/index.js";
import type { ChatResult } from "../src/nim/index.js";

const sandbox = await mkdtemp(path.join(tmpdir(), "oxygen-forge-demo-"));
const ws = new Workspace(sandbox);
console.log("Sandbox:", sandbox, "\n");

const registry = new ToolRegistry();
registry.register({
  name: "write_file",
  description: "Create or overwrite a file in the workspace.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  handler: async ({ path: p, content }: { path: string; content: string }, ctx) => {
    await ctx.workspace!.write(p, content);
    return { written: p, bytes: content.length };
  },
});
registry.register({
  name: "edit_file",
  description: "Exact string replacement in an existing file.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      oldString: { type: "string" },
      newString: { type: "string" },
    },
    required: ["path", "oldString", "newString"],
  },
  handler: async (
    { path: p, oldString, newString }: { path: string; oldString: string; newString: string },
    ctx,
  ) => {
    const r = await ctx.workspace!.edit(p, oldString, newString);
    return { edited: p, replacements: r.replacements };
  },
});

const apiKey = process.env.NVIDIA_API_KEY;

// Fall back to a scripted stub so the example always runs.
const stub: AgentModel = (() => {
  const script = [
    `<tool_call>{"name":"write_file","params":{"path":"greeting.txt","content":"hello world"}}</tool_call>`,
    `<tool_call>{"name":"edit_file","params":{"path":"greeting.txt","oldString":"world","newString":"oxygen-forge"}}</tool_call>`,
    `<done>Created greeting.txt and updated it to say "hello oxygen-forge".</done>`,
  ];
  let i = 0;
  return {
    async chat(): Promise<ChatResult> {
      const content = script[Math.min(i, script.length - 1)]!;
      i++;
      return { content, reasoning: "", finishReason: "stop", model: "stub" };
    },
  };
})();

const agent = new Agent({
  client: apiKey ? new NimClient({ apiKey }) : stub,
  model: "meta/llama-3.3-70b-instruct",
  systemPrompt:
    "You are a file-editing agent. Use the tools to accomplish the task, then signal done.",
  registry,
  workspace: ws,
  extract: "text-protocol",
  maxSteps: 8,
});

for await (const ev of agent.runStream(
  'Create greeting.txt containing "hello world", then change "world" to "oxygen-forge".',
)) {
  switch (ev.type) {
    case "model-thinking":
      process.stderr.write(`\x1b[90m${ev.text}\x1b[0m`);
      break;
    case "tool-call":
      console.log(`→ ${ev.call.name}(${JSON.stringify(ev.call.params)})`);
      break;
    case "tool-result":
      console.log(`  ✓ ${ev.name}: ${JSON.stringify(ev.result)}`);
      break;
    case "tool-error":
      console.log(`  ✗ ${ev.name}: ${ev.error}`);
      break;
    case "done":
      console.log(`\n● done (${ev.reason}): ${ev.finalText}`);
      break;
  }
}

console.log("\nFinal file contents:");
console.log(JSON.stringify(await ws.read("greeting.txt")));
