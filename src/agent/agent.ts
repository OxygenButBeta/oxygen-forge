import { TypedEmitter } from "../events/index.js";
import type { Workspace } from "../fs/index.js";
import type { ChatMessage, ChatResult } from "../nim/index.js";
import { validate } from "./schema.js";
import { ToolRegistry } from "./registry.js";
import { resolveExtractor, type CallExtractor, type ExtractStrategy } from "./extractors/index.js";
import { ToolValidationError, MaxFailuresError, AgentError } from "./errors.js";
import type {
  AgentEvent,
  AgentDoneEvent,
  AgentDoneReason,
  ParsedToolCall,
  NativeToolCall,
  ToolContext,
} from "./types.js";

/**
 * The minimal model interface the Agent needs. NimClient satisfies it, but any
 * object with a compatible `chat` works — so the loop is model-agnostic and
 * testable with a stub.
 */
export interface AgentModel {
  chat(params: {
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    signal?: AbortSignal;
    tools?: unknown[];
    /** "required" forces a tool call (nudge escalation); default "auto". */
    toolChoice?: 'auto' | 'required' | 'none';
    /** Optional per-chunk callback (NimClient supports it) — used for liveness. */
    onDelta?: (delta: { content?: string; reasoning?: string }) => void;
  }): Promise<ChatResult & { toolCalls?: NativeToolCall[] }>;
}

export interface AgentConfig {
  client: AgentModel;
  model: string;
  systemPrompt: string;
  registry: ToolRegistry;
  workspace?: Workspace;
  /**
   * Prior conversation turns to seed the run with, inserted between the system
   * prompt and the new task. Enables a multi-turn, conversational agent that
   * remembers earlier messages (and earlier tool use) instead of starting blank.
   */
  history?: ChatMessage[];
  /** Call-extraction strategy. Default "auto" (native if present, else text protocol). */
  extract?: ExtractStrategy | CallExtractor;
  /** Max loop iterations (default 12). */
  maxSteps?: number;
  /** Stop after this many model+tool tokens (approx; counted from result lengths). */
  tokenBudget?: number;
  /** Per-model-call timeout in ms (wraps each step). */
  stepTimeoutMs?: number;
  /** Stop after this many consecutive failed steps (default 3). */
  maxConsecutiveFailures?: number;
  signal?: AbortSignal;
  temperature?: number;
}

type AgentEvents = {
  event: AgentEvent;
};

/**
 * The generic "let a model use tools to accomplish a task" engine. UI-free:
 * everything is reported via a typed event stream.
 */
export class Agent {
  private readonly cfg: Required<
    Pick<AgentConfig, "maxSteps" | "maxConsecutiveFailures">
  > &
    AgentConfig;
  private readonly extractor: CallExtractor;
  private readonly emitter = new TypedEmitter<AgentEvents>();

  constructor(config: AgentConfig) {
    this.cfg = {
      maxSteps: config.maxSteps ?? 12,
      maxConsecutiveFailures: config.maxConsecutiveFailures ?? 3,
      ...config,
    };
    this.extractor = resolveExtractor(config.extract ?? "auto");
  }

  /** Subscribe to the live event stream (model-thinking, tool-call, etc.). */
  events(): TypedEmitter<AgentEvents> {
    return this.emitter;
  }

  /** Run to completion; returns the terminal done event. */
  async run(task: string): Promise<AgentDoneEvent> {
    let done: AgentDoneEvent | null = null;
    for await (const ev of this.runStream(task)) {
      if (ev.type === "done") done = ev;
    }
    if (!done) throw new AgentError("Agent loop ended without a done event");
    return done;
  }

  /** Run the loop, yielding every event. */
  async *runStream(task: string): AsyncGenerator<AgentEvent, void, void> {
    const queue: AgentEvent[] = [];
    const emit = (ev: AgentEvent) => {
      queue.push(ev);
      this.emitter.emit("event", ev);
    };

    const systemPrompt = this.extractor.augmentSystemPrompt
      ? this.extractor.augmentSystemPrompt(this.cfg.systemPrompt, this.cfg.registry)
      : this.cfg.systemPrompt;

    const messages: ChatMessage[] = [
      { role: "system", content: systemPrompt },
      ...(this.cfg.history ?? []),
      { role: "user", content: task },
    ];

    const ctx: ToolContext = {
      workspace: this.cfg.workspace,
      signal: this.cfg.signal ?? new AbortController().signal,
      emit,
    };

    let consecutiveFailures = 0;
    let tokensUsed = 0;
    let nudges = 0;
    let toolsRanThisTurn = false;
    let wrappedUp = false;
    const MAX_NUDGES = 3;
    // Transient provider conditions (429 rate limit, 502/503/504 overload) are
    // retried with backoff rather than counted as failures — they clear on
    // their own. Bounded so a provider that's HARD down still ends the run.
    let transientRetries = 0;
    const MAX_TRANSIENT_RETRIES = 5;
    // After a nudge, FORCE the next call to produce a tool call at the API
    // level (tool_choice: "required"). Some models (Nemotron with thinking)
    // narrate the exact call in their reasoning channel forever without ever
    // emitting it — polite text nudges don't reach them; the API does.
    let forceToolsNext = false;

    for (let step = 0; step < this.cfg.maxSteps; step++) {
      if (this.cfg.signal?.aborted) {
        emit({ type: "done", reason: "aborted", finalText: "" });
        yield* drain(queue);
        return;
      }
      if (this.cfg.tokenBudget && tokensUsed >= this.cfg.tokenBudget) {
        emit({ type: "done", reason: "token-budget", finalText: "" });
        yield* drain(queue);
        return;
      }

      // --- model call ---
      let result: ChatResult & { toolCalls?: NativeToolCall[] };
      try {
        // Start the call, then drain the event queue every 300ms while it's in
        // flight — the throttled model-progress events from onDelta reach the
        // consumer LIVE, so a long generation visibly streams instead of the UI
        // sitting silent until completion.
        const forceTools = forceToolsNext;
        forceToolsNext = false;
        const pending = this.callModel(
          messages,
          (chars) => emit({ type: "model-progress", chars }),
          forceTools,
        ).then(
          (r) => ({ ok: true as const, r }),
          (e: unknown) => ({ ok: false as const, e }),
        );
        for (;;) {
          const settled = await Promise.race([
            pending,
            sleep(300, this.cfg.signal).then(() => null),
          ]);
          yield* drain(queue);
          if (settled) {
            if (!settled.ok) throw settled.e;
            result = settled.r;
            break;
          }
          // User pressed Stop while the call is in flight: end NOW. (The
          // aborted sleep resolves instantly, so without this check we'd spin.)
          if (this.cfg.signal?.aborted) {
            emit({ type: "done", reason: "aborted", finalText: "" });
            yield* drain(queue);
            return;
          }
        }
      } catch (err) {
        // User cancelled (Stop): the in-flight request aborts and throws here.
        // End the run immediately with a clean `aborted` done event rather than
        // counting it as a failure or looping — otherwise the UI's "Working…"
        // never clears. ONLY the user's signal counts: a step-timeout also
        // surfaces as an AbortError, and that must fall through to the normal
        // failure path so the step is RETRIED, not silently ended.
        if (this.cfg.signal?.aborted) {
          emit({ type: "done", reason: "aborted", finalText: "" });
          yield* drain(queue);
          return;
        }
        // Rate limits (429) and transient server errors (502/503/504 — the
        // provider is briefly overloaded) are NOT real failures: wait with
        // growing backoff and retry the SAME step without consuming it or
        // counting toward the failure cap. Bounded by MAX_TRANSIENT_RETRIES so
        // a provider that's hard-down still ends the run with a clear error.
        if ((isRateLimit(err) || isTransientServerError(err)) && transientRetries < MAX_TRANSIENT_RETRIES) {
          transientRetries++;
          emit({
            type: "error",
            error: `${(err as Error).message} — retrying in a moment (${transientRetries}/${MAX_TRANSIENT_RETRIES})`,
          });
          yield* drain(queue);
          await sleep(Math.min(30_000, 6_000 * transientRetries), this.cfg.signal);
          step--; // don't consume a step on a transient wait
          continue;
        }
        consecutiveFailures++;
        emit({ type: "error", error: (err as Error).message });
        yield* drain(queue);
        if (consecutiveFailures >= this.cfg.maxConsecutiveFailures) {
          throw new MaxFailuresError(consecutiveFailures);
        }
        continue;
      }

      transientRetries = 0; // the provider answered — clear the transient streak
      tokensUsed += estimateTokens(result.content) + estimateTokens(result.reasoning);
      if (result.reasoning) emit({ type: "model-thinking", text: result.reasoning });

      let extracted = this.extractor.extract(result.content, result.toolCalls);
      // Reasoning models sometimes emit their <tool_call> (or a bare JSON call)
      // in the REASONING channel rather than the content. If the content yielded
      // nothing actionable, look in the reasoning text too so those calls run
      // instead of the turn ending with an empty/echoed answer.
      if (
        extracted.calls.length === 0 &&
        extracted.done === undefined &&
        result.reasoning
      ) {
        const fromReasoning = this.extractor.extract(result.reasoning, undefined);
        if (fromReasoning.calls.length > 0) {
          extracted = { ...fromReasoning, text: extracted.text };
        }
      }
      // Visible narration = content that isn't a copy of the reasoning (which is
      // already on screen as a "Thinking" row). Emission is DEFERRED: when this
      // turn ends the run, the text travels in `done.finalText` only — emitting
      // it as a message too made the final answer appear twice in the UI.
      const visibleText =
        extracted.text && extracted.text.trim() !== (result.reasoning ?? "").trim()
          ? extracted.text
          : "";

      // Record what the model actually produced for the next turn. Prefer real
      // content; fall back to the reasoning so the assistant turn isn't blank.
      messages.push({
        role: "assistant",
        content: result.content || result.reasoning || "",
      });

      // --- completion? ---
      if (extracted.done !== undefined) {
        emit({ type: "done", reason: "model-signaled-done", finalText: extracted.done });
        yield* drain(queue);
        return;
      }

      // --- no tool calls and not done ---
      if (extracted.calls.length === 0) {
        const answer = (extracted.text || result.content || result.reasoning || "").trim();

        // Empty response after doing work: the model is finished but gave no
        // closing message (a common "it just stopped" symptom). Make ONE wrap-up
        // call asking for a short summary, rather than nudging into a blank end.
        if (!answer && toolsRanThisTurn && !wrappedUp) {
          wrappedUp = true;
          messages.push({
            role: "user",
            content:
              "You've finished the work above. Give me a short, plain-prose summary of what you " +
              "did and how to use it. Do NOT call any more tools.",
          });
          yield* drain(queue);
          continue;
        }

        // The model sometimes DESCRIBES an action ("Let's create style.css",
        // "We need to find X. Let's search for it.") but forgets to emit the
        // actual <tool_call>. If the text reads like intent to act, nudge it to
        // emit the call instead of ending — this is the automated version of the
        // user having to type "go ahead" over and over.
        //
        // Two regimes, because both failure modes are real:
        // - BEFORE any tool has run, any intent-looking answer is nudged
        //   (including code dumped into the chat with ``` fences).
        // - AFTER tools have run, a LONG or fenced answer is a legitimate RECAP
        //   of completed work — nudging it caused an endless summary loop
        //   ("Working…" forever). But SHORT, future-intent narration with no
        //   fences ("Let's search for it") is clearly unfinished business and
        //   must still be nudged, or the run dies mid-task.
        // Mid-task narration vs a finished recap: length is NOT the signal
        // (thinking models write long plans). The tell is how the text ENDS — a
        // recap ends with conclusions; unfinished narration ends with future
        // intent ("Let's search for InteractionData.", "Let's read X.cs.").
        // Check whether any of the LAST sentences STARTS with intent phrasing —
        // an end-anchored regex breaks on dots inside file names ("X.cs.").
        const sentences = answer.trim().split(/(?<=[.!?])\s+/);
        const lastTwo = sentences.slice(-2);
        const endsWithIntent = lastTwo.some((s) =>
          /^(let'?s\b|we\s+(?:should|need|will|can|must)\b|we'?ll\b|i\s*'?ll\b|next\b|now\s+(?:we|i|let'?s)\b|then\s+(?:we|i)\b)/i.test(
            s.trim(),
          ),
        );
        const isMidTaskNarration =
          !/```/.test(answer) && (answer.length < 300 || endsWithIntent);
        if (
          !wrappedUp &&
          answer &&
          (!toolsRanThisTurn || isMidTaskNarration) &&
          intendsToActButDidntCall(answer, this.cfg.registry.list().map((t) => t.name)) &&
          nudges < MAX_NUDGES
        ) {
          nudges++;
          // If the model pasted file contents into chat (fenced block, or told the
          // user to "save the code above"), don't offer a prose escape hatch — that
          // just invites another paste. Direct it to actually write the file(s).
          const dumpedCode =
            /```/.test(answer) ||
            /\bsave (?:the |this )?(?:code|file|above|following|html|content)\b/i.test(answer);
          const nudgeContent = dumpedCode
            ? "Do NOT paste file contents into the chat for me to save manually. You have file tools — " +
              "actually create each file now by emitting a tool call for EVERY file, EXACTLY as:\n" +
              "<tool_call>\n{\"name\": \"write_file\", \"params\": {\"path\": \"index.html\", \"content\": \"...\"}}\n</tool_call>\n" +
              "Emit one call per file. Only after the files are written, give me a short plain-prose summary."
            : "You described a plan (e.g. \"Let's search…\") but did NOT emit a tool call — describing does nothing. " +
              "EMIT THE CALL NOW. Your next reply must contain ONLY the tool call block, no other text:\n" +
              "<tool_call>\n{\"name\": \"<tool>\", \"params\": { ... }}\n</tool_call>\n" +
              "Only if you already have the COMPLETE final answer for the user, reply with just that answer instead.";
          // Show the narration that triggered the nudge (the run continues, so
          // this won't duplicate a final answer).
          if (visibleText) emit({ type: "model-message", text: visibleText });
          messages.push({ role: "user", content: nudgeContent });
          // Escalate: the next call REQUIRES a tool call at the API level.
          // (Models like Nemotron narrate the call in reasoning forever; text
          // nudges alone never reach them.)
          forceToolsNext = true;
          yield* drain(queue);
          continue;
        }

        // Final answer. If still empty but work was done, give a safe default.
        let finalText = answer || (toolsRanThisTurn ? "Done." : "");
        // Nudges exhausted on a plan-without-action: be honest with the user
        // instead of ending on a cryptic narration fragment.
        if (
          nudges >= MAX_NUDGES &&
          answer &&
          intendsToActButDidntCall(answer, this.cfg.registry.list().map((t) => t.name))
        ) {
          finalText =
            answer +
            "\n\n⚠ The model repeatedly described tool calls without making them, so the run was ended. " +
            "Try re-running, or use a model that handles tools more reliably.";
        }
        emit({ type: "done", reason: "model-signaled-done", finalText });
        yield* drain(queue);
        return;
      }

      // --- execute tool calls ---
      // Narration alongside tool calls is shown (the run continues past it).
      if (visibleText) emit({ type: "model-message", text: visibleText });
      let stepHadFailure = false;
      for (const call of extracted.calls) {
        // Bail promptly if the user pressed Stop between/within tool calls.
        if (this.cfg.signal?.aborted) {
          emit({ type: "done", reason: "aborted", finalText: "" });
          yield* drain(queue);
          return;
        }
        emit({ type: "tool-call", call });
        const toolResult = await this.executeCall(call, ctx);
        if (toolResult.ok) {
          toolsRanThisTurn = true;
          emit({ type: "tool-result", name: call.name, result: toolResult.value });
          tokensUsed += estimateTokens(JSON.stringify(toolResult.value));
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.name,
            content: toJsonString(toolResult.value),
          });
        } else {
          stepHadFailure = true;
          emit({ type: "tool-error", name: call.name, error: toolResult.error });
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.name,
            content: `ERROR: ${toolResult.error}`,
          });
        }
        yield* drain(queue);
      }

      consecutiveFailures = stepHadFailure ? consecutiveFailures + 1 : 0;
      if (consecutiveFailures >= this.cfg.maxConsecutiveFailures) {
        yield* drain(queue);
        throw new MaxFailuresError(consecutiveFailures);
      }

      yield* drain(queue);
    }

    // Ran out of step budget. Instead of returning an empty answer (which looks
    // like a freeze), make ONE final call with no further tools, asking the
    // model to answer the user now using what it has already gathered.
    let finalText = "";
    try {
      const wrapUp: ChatMessage[] = [
        ...messages,
        {
          role: "user",
          content:
            "You've used your tool budget for this turn. Do NOT call any more tools. " +
            "Using everything you've already gathered above, give the user your best, " +
            "complete answer now in plain prose.",
        },
      ];
      const closing = await this.callModel(wrapUp);
      const ex = this.extractor.extract(closing.content, closing.toolCalls);
      finalText = (ex.done ?? ex.text ?? closing.content ?? "").trim();
    } catch {
      // If even the wrap-up call fails, fall back to the last assistant message.
      const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
      finalText =
        typeof lastAssistant?.content === "string" ? lastAssistant.content : "";
    }

    emit({ type: "done", reason: "max-steps", finalText });
    yield* drain(queue);
  }

  private async callModel(
    messages: ChatMessage[],
    onProgress?: (chars: number) => void,
    forceTools?: boolean,
  ): Promise<ChatResult & { toolCalls?: NativeToolCall[] }> {
    const useNative =
      this.cfg.extract === "native-tools" || this.cfg.extract === "auto";
    const tools = useNative ? this.cfg.registry.toNativeTools() : undefined;

    // Throttled liveness: report total chars received roughly every 700ms so a
    // long generation visibly streams instead of looking hung.
    let chars = 0;
    let lastReport = 0;
    const onDelta = onProgress
      ? (d: { content?: string; reasoning?: string }) => {
          chars += (d.content?.length ?? 0) + (d.reasoning?.length ?? 0);
          const now = Date.now();
          if (now - lastReport > 700) {
            lastReport = now;
            onProgress(chars);
          }
        }
      : undefined;

    const signal = this.withStepTimeout();
    const params = {
      model: this.cfg.model,
      messages,
      temperature: this.cfg.temperature,
      signal,
      ...(tools ? { tools } : {}),
      ...(tools && forceTools ? { toolChoice: "required" as const } : {}),
      ...(onDelta ? { onDelta } : {}),
    };
    if (!forceTools) return this.cfg.client.chat(params);
    // Some providers 400 on tool_choice:"required" — fall back to a normal
    // call rather than failing the step.
    try {
      return await this.cfg.client.chat(params);
    } catch {
      return this.cfg.client.chat({ ...params, toolChoice: "auto" as const });
    }
  }

  private withStepTimeout(): AbortSignal | undefined {
    if (!this.cfg.stepTimeoutMs) return this.cfg.signal;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.cfg.stepTimeoutMs);
    if (this.cfg.signal) {
      if (this.cfg.signal.aborted) ac.abort();
      else this.cfg.signal.addEventListener("abort", () => ac.abort(), { once: true });
    }
    // best-effort cleanup; the timer is short-lived
    ac.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    return ac.signal;
  }

  private async executeCall(
    call: ParsedToolCall,
    ctx: ToolContext,
  ): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
    const tool = this.cfg.registry.get(call.name);
    if (!tool) {
      const available = this.cfg.registry.list().map((t) => t.name).join(", ");
      return {
        ok: false,
        error: `Unknown tool "${call.name}". Available tools: ${available}. Re-issue the call using one of these names and the exact <tool_call> format.`,
      };
    }
    const { valid, issues } = validate(call.params, tool.parameters);
    if (!valid) {
      const schema = JSON.stringify(tool.parameters);
      return {
        ok: false,
        error: `${new ToolValidationError(call.name, issues).message}. Expected parameters schema: ${schema}`,
      };
    }
    try {
      const value = await tool.handler(call.params, ctx);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}

function toJsonString(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Crude token estimate (~4 chars/token) for budgeting — not billing-accurate. */
function estimateTokens(text: string): number {
  return Math.ceil((text?.length ?? 0) / 4);
}

function* drain(queue: AgentEvent[]): Generator<AgentEvent, void, void> {
  while (queue.length) yield queue.shift()!;
}

/**
 * Heuristic: the message reads like the model INTENDED to call a tool (described
 * an action, named a tool, or said it would "call"/"use" one) but didn't emit
 * one — so we nudge it to actually emit the call rather than ending the turn.
 * The text must not already contain a JSON object (which the extractor catches).
 * `toolNames` lets us treat a bare mention of any real tool as intent.
 */
function intendsToActButDidntCall(text: string, toolNames: string[]): boolean {
  const t = text.toLowerCase();
  if (!t.trim()) return true; // empty output with no done — definitely should retry

  // NOTE: we deliberately do NOT bail on braces here. A previous version returned
  // false when the text contained `{` and `}`, assuming "the extractor already
  // caught a JSON tool call." But this branch only runs when ZERO calls were
  // extracted, and models frequently DUMP a code file (HTML/CSS/JSON — full of
  // braces) into the chat with "save the code above as index.html" instead of
  // calling write_file. That brace bail made the nudge silently never fire for
  // exactly the file-building tasks it exists to rescue.

  // (z) Telltale of "pasted the file into chat instead of writing it": the model
  // hands the user code and tells THEM to save/create/run it. Strong signal it
  // should have called a write tool.
  const dumpedCodeForUser =
    /\bsave (?:the |this )?(?:code|file|content|html|snippet)\b/.test(t) ||
    /\bsave (?:the )?(?:above|following|code above)\b/.test(t) ||
    /\bsave (?:this )?(?:as|in|to) (?:an? )?[\w.\/-]+\.(html?|css|js|ts|jsx|tsx|json|py)\b/.test(t) ||
    /\bcopy (?:the |this )?(?:code|above|following)\b/.test(t) ||
    /\bcreate a (?:new )?file\b.*\b(?:and|then) (?:paste|save|copy)\b/.test(t) ||
    /\bpaste (?:it|this|the code)\b/.test(t) ||
    // "open index.html in a/your browser", "open the file in a browser" — the
    // model handed over a file and is telling the user how to run it themselves.
    /\bopen\b[^.\n]*\b(?:in (?:a |your |any )?(?:web )?browser|file in)\b/.test(t) ||
    /\b(?:just )?open [\w.\/-]+\.html?\b/.test(t) ||
    /```/.test(text); // a fenced code block in a "no tool call" turn = dumped code

  // (a) Mentions calling/using/invoking a tool, or a known tool name appears.
  const callsTool =
    /\b(call|calling|use|using|invoke|invoking|run|running|execute)\b/.test(t) ||
    toolNames.some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t));

  // (b) First-person intent to do something next.
  const intent =
    /\b(let'?s|let me|i'?ll|i will|i'?m going to|we (?:need to|should|will|can|must)|now (?:we|i)|next,? (?:we|i)|going to|first,? (?:we|i)|wait for (?:the )?result)\b/.test(
      t,
    );

  // (c) An explicit action verb — read-side (search/list/read) AND write-side
  // (create/write/make/edit/add/move/delete), since file-building tasks describe
  // "let's create style.css" etc.
  const action =
    /\b(search|find|look(?:ing)? (?:for|up|at|in)|list|read|open|inspect|check|grep|locate|explore|create|creating|write|writing|make|making|add(?:ing)?|edit(?:ing)?|modify|update|generate|build|move|rename|delete|remove|set up)\b/.test(
      t,
    );

  // Fire if it dumped code at the user, clearly references a tool/call, OR it
  // states intent + an action.
  return dumpedCodeForUser || callsTool || (intent && action);
}

/** Detect an abort/cancellation error (user pressed Stop). */
function isAbortError(err: unknown): boolean {
  const e = err as { name?: string; code?: string; message?: string } | undefined;
  if (!e) return false;
  if (e.name === "AbortError" || e.code === "ABORT_ERR") return true;
  const m = (e.message ?? "").toLowerCase();
  return m.includes("aborted") || m.includes("cancell");
}

/**
 * Detect a transient provider-side error (briefly overloaded / bad gateway).
 * These clear on their own within seconds — retry, don't fail the run.
 */
function isTransientServerError(err: unknown): boolean {
  const e = err as { status?: number; message?: string } | undefined;
  if (!e) return false;
  if (e.status === 502 || e.status === 503 || e.status === 504) return true;
  const m = (e.message ?? "").toLowerCase();
  return (
    m.includes("503") ||
    m.includes("502") ||
    m.includes("504") ||
    m.includes("service unavailable") ||
    m.includes("bad gateway") ||
    m.includes("gateway timeout") ||
    m.includes("overloaded") ||
    m.includes("temporarily unavailable")
  );
}

/** Detect a rate-limit error without a hard import dependency. */
function isRateLimit(err: unknown): boolean {
  const e = err as { name?: string; status?: number; message?: string } | undefined;
  if (!e) return false;
  if (e.name === "RateLimitError" || e.status === 429) return true;
  const m = (e.message ?? "").toLowerCase();
  return m.includes("rate limit") || m.includes("429") || m.includes("too many requests");
}

/** Abortable sleep (resolves early on abort). */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export type { AgentDoneReason };
