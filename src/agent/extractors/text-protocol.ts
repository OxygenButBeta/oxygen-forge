import type { ToolRegistry } from "../registry.js";
import type { ParsedToolCall, NativeToolCall } from "../types.js";
import type { CallExtractor, ExtractionResult } from "./index.js";

/**
 * The strict, parseable text protocol we define — because NIM models are
 * wildly inconsistent at native function-calling. The model is instructed to
 * emit tool calls as:
 *
 *   <tool_call>
 *   {"name": "write_file", "params": {"path": "a.txt", "content": "hi"}}
 *   </tool_call>
 *
 * and signal completion with:
 *
 *   <done>final answer text</done>
 *
 * The parser is defensive: it tolerates code fences, surrounding prose,
 * smart quotes, trailing commas, and missing closing tags.
 */

const PROTOCOL_INSTRUCTIONS = `
# Tool-calling protocol (STRICT — follow EXACTLY)

To call a tool, emit a block EXACTLY like this:

<tool_call>
{"name": "<tool_name>", "params": { ... }}
</tool_call>

RULES (critical):
- The JSON MUST include the "name" key. Always: {"name": "...", "params": {...}}.
- ALWAYS wrap the JSON in <tool_call> ... </tool_call> tags, including the closing tag.
- Emit AT MOST ONE tool call, then STOP and wait for its result before continuing.
- Do NOT just describe what you will do. If you need to act, EMIT THE CALL. Writing
  "Let's search..." or "We need to call list_dir" WITHOUT a <tool_call> block does NOTHING.
- Do NOT wrap the JSON in markdown code fences. Use double quotes. No comments.

WRONG (these do nothing):
  We need to call list_dir.{"path": ""}        ← missing tags AND missing "name"
  Let's search for InteractionRunner.          ← no call at all, just narration
  {"path": ""}                                 ← missing "name", missing tags

RIGHT:
<tool_call>
{"name": "list_dir", "params": {"path": ""}}
</tool_call>

When you are done and have your final answer, emit:

<done>your final summary for the user</done>

Available tools:
`.trim();

let counter = 0;
function nextId(): string {
  counter += 1;
  return `call_${counter}`;
}

/**
 * Strip everything that is protocol/markup rather than the model's message:
 * <tool_call>/<done> blocks, Kimi's <|...|> sentinel tokens, <think> reasoning
 * blocks, and a dangling reasoning tail ending in `</think>` (Kimi often leaks
 * "…instructions: </think> …instructions:" into the content channel). Used by
 * BOTH the text-protocol and native extractors so the duplicated tool-call JSON
 * Kimi puts in the text never shows up in the chat as a visible message.
 */
export function stripProtocolNoise(s: string): string {
  let text = s
    .replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/gi, "")
    .replace(/<done>[\s\S]*?(<\/done>|$)/gi, "")
    .replace(/<think>[\s\S]*?(<\/think>|$)/gi, "");
  // Dangling reasoning tail: an opening <think> was never sent (or arrived in the
  // reasoning channel), so the content starts with reasoning and ends at </think>.
  // Keep only what comes AFTER the last closing tag.
  const lastClose = text.toLowerCase().lastIndexOf("</think>");
  if (lastClose !== -1) text = text.slice(lastClose + "</think>".length);
  text = text
    .replace(/<\|tool_calls_section_begin\|>/g, "")
    .replace(/<\|tool_calls_section_end\|>/g, "")
    .replace(/<\|tool_call_begin\|>/g, "")
    .replace(/<\|tool_call_argument_begin\|>/g, "")
    .replace(/<\|tool_call_end\|>/g, "")
    // Stray invisible-character runs Kimi emits when confused: variation
    // selectors (FE0E/FE0F), zero-width space/joiner (200B/200D), word-joiner
    // (2060) — repeated with optional whitespace. Codepoint escapes, NOT pasted
    // literals (a pasted glyph may not match the real bytes). A single selector
    // attached to a legit emoji is untouched ({2,} run guard).
    .replace(/(?:[\uFE0E\uFE0F\u200B\u200D\u2060]+\s*){2,}/g, "")
    .trim();

  // Models sometimes ECHO raw tool-result JSON back into their reply, prefixed
  // before the actual prose ({"path":"x.cs","lines":"1-200","content":"\u2026"}
  // {"path":\u2026} Explanation starts here\u2026). Strip LEADING result-shaped objects
  // only \u2014 never JSON inside the prose, which might be intentional.
  const RESULT_KEYS = new Set([
    "path", "lines", "content", "truncated", "note", "warning", "matches",
    "tree", "written", "bytes", "created", "moved", "edited", "replacements",
    "diff", "code", "stdout", "stderr", "started", "command", "deleted",
    "rejected", "isRepo", "repeatedNote", "error",
  ]);
  let t = text;
  while (t.startsWith("{")) {
    const obj = firstJsonObject(t);
    if (!obj) break;
    const parsed = parseLooseJson(obj);
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length > 0 &&
      Object.keys(parsed).every((k) => RESULT_KEYS.has(k))
    ) {
      t = t.slice(obj.length).trimStart();
      continue;
    }
    break;
  }
  return t;
}

// Known tool names, captured when the system prompt is built, so the fallback
// parser can recognize a bare `toolName {...}` / `toolName.{...}` call (where the
// model wrote the name as text instead of inside the JSON's "name" field).
let knownToolNames: string[] = [];

export const textProtocolExtractor: CallExtractor = {
  augmentSystemPrompt(prompt: string, registry: ToolRegistry): string {
    try {
      knownToolNames = registry.list().map((t) => t.name);
    } catch {
      /* ignore */
    }
    return `${prompt}\n\n${PROTOCOL_INSTRUCTIONS}\n${registry.describeForPrompt()}`;
  },

  extract(modelOutput: string, _native?: NativeToolCall[]): ExtractionResult {
    const done = extractDone(modelOutput);

    // Kimi K2's native special-token format takes priority — its tokens are
    // unambiguous, and letting the generic <tool_call> parser see them mangles
    // the boundaries (params come out empty → "$.path required").
    const kimi = extractKimiCalls(modelOutput);
    const calls = kimi.calls.length ? kimi.calls : extractToolCalls(modelOutput);

    // Strip the tag-wrapped blocks AND Kimi's section/markup to leave readable text.
    let text = modelOutput;
    for (const block of kimi.consumed) text = text.replace(block, "");
    text = stripProtocolNoise(text);

    // Fallback for models that ignore the <tool_call> tags:
    if (calls.length === 0 && done === undefined) {
      // 1) Tool-call-shaped JSON inside a ```json/``` fenced block, even when
      //    surrounded by lots of "thinking" prose (the common failure mode where
      //    the agent appeared to "just stop"). Consume each such fence.
      const fenced = extractFencedCalls(text);
      if (fenced.calls.length) {
        calls.push(...fenced.calls);
        text = fenced.remainingText;
      } else {
        // 2) `toolName {...}` or `toolName.{...}` — the model wrote the tool name
        //    as text right before a bare params object (no "name" key, no tags).
        const named = extractNamedCall(text);
        if (named) {
          calls.push(named.call);
          text = named.remainingText;
        } else {
          // 3) A bare JSON object that IS essentially the whole message.
          const bare = extractBareJsonCall(text);
          if (bare) {
            calls.push(bare.call);
            text = bare.remainingText;
          }
        }
      }
    }

    return { calls, text, done };
  },
};

/**
 * Moonshot Kimi K2's NATIVE tool-call format uses special sentinel tokens rather
 * than the OpenAI `<tool_call>` JSON convention. When NIM returns Kimi's raw text
 * (native function-calling not honored end-to-end), the call looks like:
 *
 *   <|tool_calls_section_begin|>
 *   <|tool_call_begin|>functions.write_file:0<|tool_call_argument_begin|>{"path":"a.html","content":"..."}<|tool_call_end|>
 *   <|tool_calls_section_end|>
 *
 * The function id is `functions.<name>:<index>` and the JSON arguments follow the
 * argument-begin token. We parse this directly (per Moonshot's tool_call_guidance)
 * instead of letting the generic parser mangle the boundaries.
 * Ref: github.com/MoonshotAI/Kimi-K2/blob/main/docs/tool_call_guidance.md
 */
function extractKimiCalls(output: string): { calls: ParsedToolCall[]; consumed: string[] } {
  const calls: ParsedToolCall[] = [];
  const consumed: string[] = [];
  if (!output.includes("<|tool_call_begin|>")) return { calls, consumed };

  // Match each call block individually. The argument JSON runs from the
  // argument-begin token up to the call-end token (or, if the model omitted the
  // closing token, up to the next call-begin / section-end / end of string).
  const callRe =
    /<\|tool_call_begin\|>\s*(?:functions\.)?([a-zA-Z_][\w-]*)\s*(?::\s*\d+)?\s*<\|tool_call_argument_begin\|>([\s\S]*?)(?:<\|tool_call_end\|>|(?=<\|tool_call_begin\|>)|<\|tool_calls_section_end\|>|$)/g;

  let m: RegExpExecArray | null;
  while ((m = callRe.exec(output)) !== null) {
    const name = m[1];
    if (!name) continue;
    const argStr = (m[2] ?? "").trim();
    // The arguments are a JSON object. Use the balanced-brace scanner so trailing
    // tokens/whitespace after the object don't break parsing, then loose-parse.
    const objStr = firstJsonObject(argStr) ?? argStr;
    let parsed = parseLooseJson(objStr);
    let params: unknown;
    if (parsed && typeof parsed === "object") {
      params = parsed;
    } else {
      // Invalid JSON (unescaped quotes in content, the usual culprit). Reuse the
      // repair path: wrap as a {name,params} object string so repairToolCall can
      // recover path/content by hand.
      const repaired = repairToolCall(`{"name":"${name}","params":${objStr}}`);
      params = repaired?.params ?? {};
    }
    calls.push({ id: nextId(), name, params: params as Record<string, unknown> });
    consumed.push(m[0]);
  }
  return { calls, consumed };
}

/**
 * Recognize `toolName {...}` / `toolName.{...}` / `toolName: {...}` where the
 * model named a KNOWN tool in prose and put the params (without a "name" key)
 * right after it — a common protocol slip. Returns the call + remaining text.
 */
function extractNamedCall(
  text: string,
): { call: ParsedToolCall; remainingText: string } | null {
  if (knownToolNames.length === 0) return null;
  for (const name of knownToolNames) {
    // name optionally followed by . or : then a {...} object.
    const re = new RegExp(`\\b${escapeRe(name)}\\b\\s*[.:]?\\s*(\\{)`, "i");
    const m = re.exec(text);
    if (!m) continue;
    const braceStart = m.index + m[0]!.length - 1;
    const objStr = firstJsonObject(text.slice(braceStart));
    if (!objStr) continue;
    const parsed = parseLooseJson(objStr);
    // The object is the PARAMS (no "name"); if it happens to carry a name, honor it.
    const explicit = normalizeCall(parsed);
    const params =
      parsed && typeof parsed === "object" && !(parsed as any).name ? parsed : (explicit?.params ?? {});
    const callName = explicit?.name ?? name;
    const consumed = text.slice(m.index, braceStart + objStr.length);
    const remaining = text.replace(consumed, "").trim();
    // Guard: only accept if what's left is short-ish (don't hijack a long answer).
    if (remaining.length > 400) return null;
    return { call: { id: nextId(), name: callName, params }, remainingText: remaining };
  }
  return null;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Pull tool-call-shaped JSON objects out of ```json … ``` (or bare ```) fences. */
function extractFencedCalls(text: string): { calls: ParsedToolCall[]; remainingText: string } {
  const calls: ParsedToolCall[] = [];
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let remaining = text;
  let m: RegExpExecArray | null;
  const consumed: string[] = [];
  while ((m = fenceRe.exec(text)) !== null) {
    const inner = m[1]!.trim();
    const parsed = parseLooseJson(inner);
    const call = normalizeCall(parsed);
    if (call) {
      calls.push(call);
      consumed.push(m[0]);
    }
  }
  for (const block of consumed) remaining = remaining.replace(block, "");
  return { calls, remainingText: remaining.trim() };
}

/** A tool call is "shaped like" { name|tool|tool_name: string, params|args|... }. */
function normalizeCall(obj: any): ParsedToolCall | null {
  if (!obj || typeof obj !== "object") return null;
  const name = obj.name ?? obj.tool ?? obj.tool_name ?? obj.function;
  if (typeof name !== "string" || !name) return null;

  let params: unknown =
    obj.params ?? obj.arguments ?? obj.args ?? obj.parameters ?? obj.input;

  // Models sometimes DOUBLE-ENCODE params as a JSON string, e.g.
  // {"name":"make_dir","params":"{\"path\":\"Kimi\"}"}. Decode it.
  if (typeof params === "string") {
    const trimmed = params.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      const decoded = parseLooseJson(trimmed);
      if (decoded && typeof decoded === "object") params = decoded;
    }
  }

  // If there's no params object at all, the model likely HOISTED the args to the
  // top level (a very common slip on single-arg tools):
  //   {"name":"make_dir","path":"Kimi"}  →  params should be {"path":"Kimi"}.
  // Recover by taking every key that isn't a call-envelope key.
  if (!params || typeof params !== "object") {
    const envelopeKeys = new Set([
      "name", "tool", "tool_name", "function",
      "params", "arguments", "args", "parameters", "input",
    ]);
    const hoisted: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (!envelopeKeys.has(k)) hoisted[k] = v;
    }
    params = Object.keys(hoisted).length > 0 ? hoisted : {};
  }

  return { id: nextId(), name, params };
}

/**
 * Try to read a single bare JSON tool call from free text (no tags). Only
 * triggers when the text, once the JSON object is removed, is short/empty — so
 * normal prose that happens to contain braces isn't misread as a call.
 */
function extractBareJsonCall(
  text: string,
): { call: ParsedToolCall; remainingText: string } | null {
  const t = text.trim();
  if (!t.includes("{") || !t.includes("}")) return null;
  const first = t.indexOf("{");
  const last = t.lastIndexOf("}");
  if (last <= first) return null;
  const jsonSlice = t.slice(first, last + 1);
  const parsed = parseLooseJson(jsonSlice);
  const call = normalizeCall(parsed);
  if (!call) return null;
  const remaining = (t.slice(0, first) + t.slice(last + 1)).trim();
  // Guard: don't hijack a long prose answer that merely embeds a JSON block.
  if (remaining.length > 240) return null;
  return { call, remainingText: remaining };
}

function extractDone(output: string): string | undefined {
  const m = /<done>([\s\S]*?)(<\/done>|$)/.exec(output);
  return m ? m[1]!.trim() : undefined;
}

function extractToolCalls(output: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  // Split on each <tool_call> opener so multiple calls are parsed independently,
  // even when the model omits the </tool_call> closers (a common failure: the
  // model repeats the same call, and a naive non-greedy regex would glue the two
  // un-closed blocks together and fail to parse either).
  const segments = output.split(/<tool_call>/i).slice(1); // drop text before the first opener
  for (const seg of segments) {
    // The call body ends at the closing tag, the next opener, or end of string.
    const end = seg.search(/<\/tool_call>|<tool_call>/i);
    const body = end === -1 ? seg : seg.slice(0, end);
    // Grab the first {...} object from the body (tolerant of leading whitespace).
    const obj = firstJsonObject(body);
    const parsed = obj ? parseLooseJson(obj) : null;
    let call = normalizeCall(parsed);

    // CRITICAL: when a file's `content` (or an edit's `newString`) contains
    // UNescaped double quotes — which Kimi & others emit constantly for HTML/JSON
    // code — the balanced-brace scanner mis-tracks the string and parseLooseJson
    // either fails OR succeeds with a TRUNCATED object (content cut at the first
    // inner quote, or params empty). normalizeCall then returns a non-null but
    // INCOMPLETE call, so the old `if (!call)` guard skipped repair and we shipped
    // empty params → "$.path/$.content required". So: run repair whenever the
    // parsed call looks incomplete, and keep whichever recovers more.
    if (obj) {
      const wantsContent = /"\s*(?:content|newString)\s*"\s*:/.test(body);
      const incomplete =
        !call ||
        !call.params ||
        typeof call.params !== "object" ||
        Object.keys(call.params as object).length === 0 ||
        // declared a content/newString key but it didn't survive parsing
        (wantsContent &&
          (call.params as Record<string, unknown>).content === undefined &&
          (call.params as Record<string, unknown>).newString === undefined) ||
        // has a path-style tool but no path recovered
        ((call.params as Record<string, unknown>).path === undefined &&
          /"\s*path\s*"\s*:/.test(body));
      if (incomplete) {
        // Repair against the FULL body, not the (possibly truncated) scanned obj —
        // matchLongValue needs to see content up to the real closing quote, which
        // the brace scanner may have cut short on the first unescaped inner quote.
        const repaired = repairToolCall(body);
        if (repaired && repaired.params && Object.keys(repaired.params).length > 0) {
          // Prefer repaired params when it recovered more fields than the parse did.
          const parsedCount = call?.params ? Object.keys(call.params as object).length : 0;
          const repairedCount = Object.keys(repaired.params).length;
          if (!call || repairedCount >= parsedCount) call = repaired;
        }
      }
    }
    if (call) calls.push(call);
  }
  return calls;
}

/**
 * Best-effort repair of a tool-call JSON object whose long string value has
 * unescaped inner quotes (so JSON.parse fails). Recovers `name` and the params
 * by extracting each known key's value as the text up to the next key or the end.
 * Handles the common write_file / edit_file shapes.
 */
function repairToolCall(raw: string): ParsedToolCall | null {
  const name = matchStringValue(raw, "name") ?? matchStringValue(raw, "tool") ?? matchStringValue(raw, "tool_name");
  if (!name) return null;
  const params: Record<string, unknown> = {};
  // Scalar/short fields first.
  for (const key of ["path", "from", "to", "query", "pattern", "command", "oldString"]) {
    const v = matchStringValue(raw, key);
    if (v !== null) params[key] = v;
  }
  for (const key of ["isRegex", "replaceAll"]) {
    const m = new RegExp(`"${key}"\\s*:\\s*(true|false)`, "i").exec(raw);
    if (m && m[1]) params[key] = m[1].toLowerCase() === "true";
  }
  // Long content fields: grab everything from the key's opening quote to the LAST
  // quote before the object closes — tolerant of unescaped quotes inside.
  for (const key of ["content", "newString"]) {
    const v = matchLongValue(raw, key);
    if (v !== null) {
      // A REPAIRED (invalid-JSON) call whose recovered content carries protocol
      // tags or the model's own narration is almost always TRUNCATED garbage —
      // the model bled a second tool_call / its thinking into the string. Writing
      // it would corrupt the file. Reject the whole call so the loop nudges the
      // model to re-emit cleanly, rather than persisting broken content.
      if (looksCorruptContent(v)) return null;
      params[key] = v;
    }
  }
  return { id: nextId(), name, params };
}

/**
 * Heuristic: does this recovered string look like truncated/garbled model output
 * rather than a real file the model meant to write? We ONLY apply this to content
 * salvaged by the REPAIR path (already known-invalid JSON), so false positives
 * just trigger a clean retry — cheap insurance against writing corrupt files.
 */
export function looksCorruptContent(s: string): boolean {
  if (!s) return false;
  // Protocol/thinking tags should never appear inside a file the model is writing.
  if (/<\/?tool_call>|<\/?done>|<\/?think>|<\|.*?\|>/.test(s)) return true;
  // Narration phrases that mean the model started talking mid-file (truncation).
  if (/\b(I'?ll create|let me create|I need to create|Let me build|I'?ll build the|I'?ll write the three files)\b/i.test(s)) return true;
  // A dangling JSON key tail like  "}} {"name":"write_file","params":{"path":  →
  // a second call leaked into this content.
  if (/"name"\s*:\s*"(write_file|edit_file|make_dir|read_file)"/.test(s)) return true;
  return false;
}

/** Match a normal (short) JSON string value for `key`, unescaping standard escapes. */
function matchStringValue(raw: string, key: string): string | null {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const m = re.exec(raw);
  if (!m || m[1] === undefined) return null;
  return unescapeJsonString(m[1]);
}

/**
 * Match a LONG string value (content/newString) that may contain unescaped inner
 * quotes: take from the opening quote after `"key":` to the last `"` that's
 * followed by optional whitespace and `}` (the object end). Unescape \n, \t, \".
 */
function matchLongValue(raw: string, key: string): string | null {
  const startKey = new RegExp(`"${key}"\\s*:\\s*"`).exec(raw);
  if (!startKey) return null;
  const valueStart = startKey.index + startKey[0].length;
  // Find the last quote in the remaining text that closes the value (before the
  // final braces). Trim trailing }} / } and whitespace, then drop the last ".
  let tail = raw.slice(valueStart);
  // Remove a trailing run of }/whitespace.
  const closeMatch = /"\s*}*\s*$/.exec(tail);
  const endQuote = closeMatch ? closeMatch.index : tail.lastIndexOf('"');
  if (endQuote === -1) return null;
  const value = tail.slice(0, endQuote);
  return unescapeJsonString(value);
}

/** Apply the standard JSON string unescapes (the model usually escapes \n etc.). */
function unescapeJsonString(s: string): string {
  return s
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

/** Extract the first balanced {...} JSON object substring from text, or null. */
function firstJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  // Unbalanced (truncated) — return from the first { to end as a best effort.
  return text.slice(start);
}

/** Parse JSON defensively: strip code fences, smart quotes, trailing commas. */
export function parseLooseJson(input: string): unknown | null {
  let s = input.trim();

  // strip ```json ... ``` or ``` ... ``` fences
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();

  // if there's surrounding prose, grab the outermost {...}
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first !== -1 && last !== -1 && last > first) {
    s = s.slice(first, last + 1);
  }

  // normalize smart quotes
  s = s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");

  // Models routinely put RAW newlines/tabs inside JSON string values (writing a
  // file's content verbatim) — JSON.parse rejects raw control characters. As a
  // last attempt, escape them: that is invariably what the model meant.
  const controlEscaped = stripTrailingCommas(s).replace(/[\u0000-\u001F]/g, (ch) =>
    ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : "",
  );
  const attempts = [s, stripTrailingCommas(s), controlEscaped];
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch {
      /* try next */
    }
  }
  return null;
}

function stripTrailingCommas(s: string): string {
  return s.replace(/,(\s*[}\]])/g, "$1");
}
