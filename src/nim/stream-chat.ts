import { TimeoutError, ProviderError } from "./errors.js";
import { DEFAULT_CHAT_BASE_URL, errorForResponse, linkSignals } from "./http.js";
import { rateLimiterForModel } from "./rate-limit.js";

/** A single content part for a multimodal (vision) message. */
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  /**
   * Plain text, or an array of content parts for vision models (text + images
   * as data: or http URLs), following the OpenAI/NIM multimodal schema.
   */
  content: string | ChatContentPart[];
  name?: string;
  tool_call_id?: string;
}

/** A fragment of a native tool call as it streams in (OpenAI delta format). */
export interface ToolCallFragment {
  index: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

export interface ChatDelta {
  /** Incremental assistant content. */
  content?: string;
  /** Incremental reasoning channel (some models stream `reasoning_content`). */
  reasoning?: string;
  /** Native tool-call fragments (reassembled by index across chunks). */
  toolCalls?: ToolCallFragment[];
}

/** A fully-assembled native tool call (OpenAI shape). */
export interface NativeToolCall {
  id: string;
  function: { name: string; arguments: string };
}

export interface StreamChatParams {
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  /**
   * Request the model's separate reasoning/thinking channel. For NIM reasoning
   * models this sends `chat_template_kwargs: { thinking, enable_thinking }` plus
   * a `reasoning_budget`; the response's `reasoning_content` is surfaced as
   * ChatDelta.reasoning. Harmless to leave off for non-reasoning models. If a
   * model rejects these knobs with a 400, the request is retried once without
   * them (transparent degrade).
   */
  reasoning?: boolean;
  /** Token budget for the reasoning channel (defaults to maxTokens, else 4096). */
  reasoningBudget?: number;
  /** Native OpenAI-style tool/function definitions to offer the model. */
  tools?: unknown[];
  /**
   * Tool-choice mode (default "auto"). "required" FORCES the model to emit a
   * tool call — the recovery for models that keep narrating a call in their
   * reasoning channel without ever making it.
   */
  toolChoice?: 'auto' | 'required' | 'none';
  signal?: AbortSignal;
  /** Abort if no bytes arrive for this long (default 30_000). The streaming watchdog. */
  idleTimeoutMs?: number;
  /** Hard ceiling on the whole request (default: none). */
  totalTimeoutMs?: number;
  baseUrl?: string;
  onDelta?: (delta: ChatDelta) => void;
}

/**
 * Build the JSON request body. NIM is OpenAI-compatible; reasoning knobs go at
 * the top level (the Python SDK flattens `extra_body` to the same place).
 * `dropReasoning` produces the fallback body used when a model 400s on them.
 */
function buildBody(params: StreamChatParams, dropReasoning: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    temperature: params.temperature,
    max_tokens: params.maxTokens,
    top_p: params.topP,
    stream: true,
  };
  if (params.reasoning && !dropReasoning) {
    body.chat_template_kwargs = { thinking: true, enable_thinking: true };
    body.reasoning_budget = params.reasoningBudget ?? params.maxTokens ?? 4096;
  }
  if (params.tools && Array.isArray(params.tools) && params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = params.toolChoice ?? "auto";
  }
  return body;
}

/** True if a 400 body complains about the reasoning knobs (so we can retry without them). */
function isReasoningParamError(status: number, body: string): boolean {
  if (status !== 400) return false;
  const b = body.toLowerCase();
  return (
    b.includes("reasoning_budget") ||
    b.includes("chat_template") ||
    b.includes("enable_thinking") ||
    b.includes("reasoning_content")
  );
}

export interface ChatResult {
  content: string;
  reasoning: string;
  finishReason: string | null;
  model: string;
  /** Native tool calls the model requested (reassembled from the stream). */
  toolCalls?: NativeToolCall[];
}

/**
 * Stream a chat completion as ChatDelta objects. Surfaces BOTH the `content`
 * delta and the separate `reasoning_content` delta that some NIM models emit.
 *
 * Two independent timeouts:
 *   - idleTimeoutMs: aborts if no bytes arrive for that long (stalled connection)
 *   - totalTimeoutMs: hard ceiling on the whole request
 *
 * Yields each delta; also invokes onDelta if provided.
 */
export async function* streamChat(params: StreamChatParams): AsyncGenerator<ChatDelta, void, void> {
  const idleMs = params.idleTimeoutMs ?? 30_000;
  const baseUrl = params.baseUrl ?? DEFAULT_CHAT_BASE_URL;

  const controller = new AbortController();
  const unlink = linkSignals(params.signal, controller);

  let idleTimer: NodeJS.Timeout | undefined;
  let totalTimer: NodeJS.Timeout | undefined;
  let timedOutKind: "idle" | "total" | null = null;

  const armIdle = () => {
    // idleTimeoutMs <= 0 disables the idle watchdog entirely (callers that want
    // to let slow "thinking" models run unbounded and leave stopping to the user).
    if (idleMs <= 0) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOutKind = "idle";
      controller.abort();
    }, idleMs);
  };
  if (params.totalTimeoutMs && params.totalTimeoutMs > 0) {
    totalTimer = setTimeout(() => {
      timedOutKind = "total";
      controller.abort();
    }, params.totalTimeoutMs);
  }

  const cleanup = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (totalTimer) clearTimeout(totalTimer);
    unlink();
  };

  const doFetch = (dropReasoning: boolean): Promise<Response> =>
    fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(buildBody(params, dropReasoning)),
      signal: controller.signal,
    });

  const limiter = rateLimiterForModel(params.model);
  let res: Response;
  try {
    // Each model has its own RPM window. Acquire BEFORE arming the idle watchdog
    // (a queued wait isn't a stalled connection). Aborting cancels the wait too.
    await limiter.acquire(controller.signal);
    armIdle();
    res = await doFetch(false);

    // Reasoning-knobs 400 → retry once without them.
    if (res.status === 400 && params.reasoning) {
      const body = await res.clone().text().catch(() => "");
      if (isReasoningParamError(400, body)) {
        armIdle();
        res = await doFetch(true);
      }
    }

    // 429 backstop: NVIDIA's per-model cap is fuzzy and sends no Retry-After, so
    // on a rate-limit response we back off and retry the SAME call rather than
    // failing. The limiter's throttle listeners fire so the UI shows the wait.
    let attempt = 0;
    const MAX_429_RETRIES = 6;
    while (res.status === 429 && attempt < MAX_429_RETRIES) {
      if (controller.signal.aborted) break;
      attempt++;
      // Notify listeners (UI) of the wait, then sleep with backoff (5s, 8s, 11s…).
      const backoffMs = 5000 + (attempt - 1) * 3000;
      limiter.notifyThrottle(backoffMs);
      // Tell the limiter to treat the window as full for a bit so concurrent
      // calls to this model also hold off.
      limiter.penalize(backoffMs);
      await abortableDelay(backoffMs, controller.signal);
      if (controller.signal.aborted) break;
      armIdle();
      res = await doFetch(params.reasoning ? false : false);
    }
  } catch (err) {
    cleanup();
    if (timedOutKind) throw new TimeoutError(timedOutKind, timedOutKind === "idle" ? idleMs : params.totalTimeoutMs!);
    throw new ProviderError(`Network error: ${(err as Error).message}`);
  }

  if (!res.ok) {
    cleanup();
    throw await errorForResponse(res);
  }
  if (!res.body) {
    cleanup();
    throw new ProviderError("Response had no body to stream");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      let chunk: { done: false; value: Uint8Array } | { done: true; value?: undefined };
      try {
        chunk = await reader.read();
      } catch (err) {
        if (timedOutKind) {
          throw new TimeoutError(timedOutKind, timedOutKind === "idle" ? idleMs : params.totalTimeoutMs!);
        }
        throw new ProviderError(`Stream read error: ${(err as Error).message}`);
      }
      if (chunk.done) break;

      // bytes arrived → reset the idle watchdog
      armIdle();

      buffer += decoder.decode(chunk.value, { stream: true });

      // SSE frames are separated by blank lines.
      let sepIndex: number;
      while ((sepIndex = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sepIndex);
        buffer = buffer.slice(sepIndex + 2);
        const delta = parseSseFrame(frame);
        if (delta === "DONE") return;
        if (delta) {
          if (params.onDelta) params.onDelta(delta);
          yield delta;
        }
      }
    }
  } finally {
    cleanup();
    reader.releaseLock();
  }
}

/** A delay that resolves early (without error) if the signal aborts. */
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Parse one SSE frame into a ChatDelta, "DONE", or null (keepalive/comment). */
function parseSseFrame(frame: string): ChatDelta | "DONE" | null {
  // A frame can have multiple `data:` lines; OpenAI-style uses one.
  const dataLines = frame
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim());
  if (dataLines.length === 0) return null;

  const payload = dataLines.join("");
  if (payload === "[DONE]") return "DONE";

  let json: any;
  try {
    json = JSON.parse(payload);
  } catch {
    return null; // partial/garbled frame — skip defensively
  }

  const choice = json?.choices?.[0];
  const d = choice?.delta;
  if (!d) return null;

  const out: ChatDelta = {};
  if (typeof d.content === "string" && d.content.length > 0) out.content = d.content;
  // The separate reasoning channel some NIM models stream:
  const reasoning = d.reasoning_content ?? d.reasoning;
  if (typeof reasoning === "string" && reasoning.length > 0) out.reasoning = reasoning;
  // Native tool-call fragments (OpenAI delta format).
  if (Array.isArray(d.tool_calls) && d.tool_calls.length > 0) {
    out.toolCalls = d.tool_calls.map((tc: any, i: number) => ({
      index: typeof tc.index === "number" ? tc.index : i,
      id: tc.id,
      function: tc.function ? { name: tc.function.name, arguments: tc.function.arguments } : undefined,
    }));
  }

  if (out.content === undefined && out.reasoning === undefined && out.toolCalls === undefined) return null;
  return out;
}

/** Reassemble streamed tool-call fragments (by index) into complete calls. */
export function assembleToolCalls(fragments: ToolCallFragment[]): NativeToolCall[] {
  const byIndex = new Map<number, { id: string; name: string; args: string }>();
  for (const f of fragments) {
    const cur = byIndex.get(f.index) ?? { id: "", name: "", args: "" };
    if (f.id) cur.id = f.id;
    if (f.function?.name) cur.name = f.function.name;
    if (f.function?.arguments) cur.args += f.function.arguments;
    byIndex.set(f.index, cur);
  }
  return [...byIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([i, c]) => ({
      id: c.id || `native_${i}`,
      function: { name: c.name, arguments: c.args },
    }))
    .filter((c) => c.function.name);
}

/**
 * Non-streaming convenience: accumulate the stream into a single result.
 * `onDelta` still fires per chunk (via streamChat) — callers can surface
 * progress for long generations without managing the stream themselves.
 */
export async function chat(params: StreamChatParams): Promise<ChatResult> {
  let content = "";
  let reasoning = "";
  const toolFragments: ToolCallFragment[] = [];
  for await (const delta of streamChat(params)) {
    if (delta.content) content += delta.content;
    if (delta.reasoning) reasoning += delta.reasoning;
    if (delta.toolCalls) toolFragments.push(...delta.toolCalls);
  }
  const toolCalls = assembleToolCalls(toolFragments);
  return {
    content,
    reasoning,
    finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
    model: params.model,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}
