/**
 * Example (a): Stream a chat completion from a NIM model.
 *
 * Run:  NVIDIA_API_KEY=nvapi-... npx tsx examples/01-stream-chat.ts
 *
 * Demonstrates: streaming deltas, the separate reasoning channel, and the
 * idle-timeout watchdog.
 */
import { NimClient } from "../src/nim/index.js";

const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) {
  console.error("Set NVIDIA_API_KEY to run this example.");
  process.exit(1);
}

const nim = new NimClient({ apiKey, idleTimeoutMs: 30_000 });

const model = "meta/llama-3.3-70b-instruct";
console.log(`Streaming from ${model}...\n`);

let inReasoning = false;
for await (const delta of nim.streamChat({
  model,
  messages: [
    { role: "system", content: "You are concise." },
    { role: "user", content: "In two sentences, what is an async iterator in JS?" },
  ],
  temperature: 0.3,
})) {
  // Some models emit a separate reasoning channel before the answer.
  if (delta.reasoning) {
    if (!inReasoning) {
      process.stdout.write("\n[reasoning] ");
      inReasoning = true;
    }
    process.stdout.write(delta.reasoning);
  }
  if (delta.content) {
    if (inReasoning) {
      process.stdout.write("\n\n[answer] ");
      inReasoning = false;
    }
    process.stdout.write(delta.content);
  }
}
process.stdout.write("\n");
