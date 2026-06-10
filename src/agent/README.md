# `oxygen-forge/agent`

The model-agnostic orchestration primitive: "let a model use tools to accomplish a task." UI-free — everything is reported via a typed event stream.

## Why a text protocol, not native function-calling

NIM models are **wildly inconsistent** at native function-calling. So the agent ships a robust, defensive text-protocol parser and makes the extraction strategy pluggable:

- `"text-protocol"` — the model emits `<tool_call>{...}</tool_call>` and `<done>...</done>`; we parse defensively (tolerates code fences, partial JSON, trailing commas, smart quotes, missing closing tags).
- `"native-tools"` — use the model's native `tool_calls` array (only for models that do it reliably).
- `"auto"` (default) — prefer native calls when the model returned them, else fall back to the text protocol. Always augments the system prompt with the text protocol so it works either way.

## Usage

```ts
import { Agent, ToolRegistry } from "oxygen-forge/agent";
import { NimClient } from "oxygen-forge/nim";
import { Workspace } from "oxygen-forge/fs";

const registry = new ToolRegistry();
registry.register({
  name: "write_file",
  description: "Write a file in the workspace",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  handler: async ({ path, content }, ctx) => {
    await ctx.workspace!.write(path, content);
    return { written: path };
  },
});

const agent = new Agent({
  client: new NimClient({ apiKey }),
  model: "meta/llama-3.3-70b-instruct",
  systemPrompt: "You are a coding agent.",
  registry,
  workspace: new Workspace("/sandbox"),
  extract: "auto",
  maxSteps: 12,
  maxConsecutiveFailures: 3,
  tokenBudget: 50_000,
});

// Live event stream:
for await (const ev of agent.runStream("Create a README with a hello world snippet.")) {
  switch (ev.type) {
    case "model-thinking": process.stderr.write(ev.text); break;
    case "tool-call": console.log("→", ev.call.name, ev.call.params); break;
    case "tool-result": console.log("✓", ev.name); break;
    case "tool-error": console.error("✗", ev.name, ev.error); break;
    case "done": console.log("done:", ev.reason, ev.finalText); break;
  }
}

// Or just run to completion:
const done = await agent.run("...");
```

## Guards baked in

- **Per-step timeout** (`stepTimeoutMs`) wraps each model call.
- **Total budget** (`maxSteps`, `tokenBudget`).
- **AbortSignal** to cancel mid-run (`done.reason === "aborted"`).
- **Max consecutive failures** (`maxConsecutiveFailures`, default 3) → throws `MaxFailuresError` so a broken model can't loop forever.
- **Schema validation** — each proposed call is validated against the tool's JSON Schema before the handler runs; a mismatch becomes a `tool-error` fed back to the model, not a crash.

## The model interface

`Agent` needs only an object with a compatible `chat(...)` — `NimClient` satisfies it, and you can pass a stub for tests. That's what keeps the loop model-agnostic.
