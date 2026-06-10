# `oxygen-forge/nim`

A typed client for NVIDIA NIM — both the OpenAI-compatible chat endpoint (`integrate.api.nvidia.com`) and the image-gen endpoint (`ai.api.nvidia.com`). This is the module the package exists for.

## Streaming chat (with idle watchdog)

```ts
import { NimClient } from "oxygen-forge/nim";

const nim = new NimClient({ apiKey: process.env.NVIDIA_API_KEY!, idleTimeoutMs: 30_000 });

for await (const delta of nim.streamChat({
  model: "meta/llama-3.3-70b-instruct",
  messages: [{ role: "user", content: "Explain async iterators." }],
})) {
  if (delta.reasoning) process.stderr.write(delta.reasoning); // separate channel
  if (delta.content) process.stdout.write(delta.content);
}
```

Two **independent** timeouts protect against unreliable free/remote endpoints:

- `idleTimeoutMs` — aborts if no bytes arrive for that long (a *stalled* connection). Default 30s.
- `totalTimeoutMs` — hard ceiling on the whole request.

Both `content` and `reasoning_content` deltas are surfaced — `reasoning_content` is the separate reasoning channel some NIM models (e.g. DeepSeek R1) stream.

## Non-streaming + fallback

```ts
const nim = new NimClient({
  apiKey,
  fallback: { model: "meta/llama-3.1-70b-instruct" }, // retried once on ProviderError
});
const { content, reasoning } = await nim.chat({ model: "deepseek-ai/deepseek-r1", messages });
```

## Image generation

```ts
import { generateImage } from "oxygen-forge/nim";

const img = await generateImage({
  apiKey,
  model: "flux.1-dev",
  prompt: "a misty forest at dawn",
  width: 1024,
  height: 1024,
});
await fs.writeFile("out.png", img.bytes); // raw bytes, base64-decoded from artifacts[0].base64
```

**Dimensions are snapped** to the provider's allowed set. Flux on NIM accepts multiples of **64** within **[256, 1344]**; `snapImageDimensions()` clamps and rounds to the nearest valid pair.

## Model catalog

`NIM_MODELS` is a hand-curated list with `{ contextWindow, supportsReasoning, supportsTools, supportsImages, speed, quality, notes }`. Add a model by appending an entry. `getModel(id)` looks one up; `client.listModels()` queries the live `/models` endpoint.

> Most NIM models are unreliable at native tool calling — note the `supportsTools` field and prefer `oxygen-forge/agent`'s text-protocol extractor.

## Concurrency limiter

```ts
import { runLimited } from "oxygen-forge/nim";

const results = await runLimited(
  prompts.map((p) => () => nim.chat({ model, messages: [{ role: "user", content: p }] })),
  4, // at most 4 in flight
);
// never rejects: results are { ok: true, value } | { ok: false, error }
```

## Errors

`AuthError` (401/403), `RateLimitError` (429, with `retryAfterMs`), `TimeoutError` (`kind: "idle" | "total"`), `ProviderError` (everything else, carries `status` + `body`).
