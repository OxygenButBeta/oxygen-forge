import type { ToolRegistry } from "../registry.js";
import type { ParsedToolCall, NativeToolCall } from "../types.js";
import { textProtocolExtractor } from "./text-protocol.js";
import { nativeToolsExtractor } from "./native-tools.js";

export interface ExtractionResult {
  calls: ParsedToolCall[];
  /** Human-readable leftover text (e.g. the model's narration). */
  text: string;
  /** Present and the loop ends when the model signals completion. */
  done?: string;
}

export interface CallExtractor {
  /** Inject protocol instructions into the system prompt (text-protocol only). */
  augmentSystemPrompt?(prompt: string, registry: ToolRegistry): string;
  /** Parse model output (defensively) into tool calls + leftover text + done. */
  extract(modelOutput: string, native?: NativeToolCall[]): ExtractionResult;
}

export type ExtractStrategy = "native-tools" | "text-protocol" | "auto";

export { textProtocolExtractor } from "./text-protocol.js";
export { nativeToolsExtractor } from "./native-tools.js";
export { parseLooseJson } from "./text-protocol.js";

/**
 * The "auto" extractor: prefer native tool calls when the model returned them,
 * otherwise fall back to parsing the text protocol. This is the robust default
 * given how inconsistent NIM models are — it works whether or not the model
 * honored native tools, and always augments the prompt with the text protocol.
 */
export const autoExtractor: CallExtractor = {
  augmentSystemPrompt(prompt, registry) {
    return textProtocolExtractor.augmentSystemPrompt!(prompt, registry);
  },
  extract(modelOutput: string, native?: NativeToolCall[]): ExtractionResult {
    if (native && native.length > 0) {
      const fromNative = nativeToolsExtractor.extract(modelOutput, native);

      // Some models (notably Kimi K2 via NIM) emit a native tool call whose
      // `arguments` are EMPTY or unparseable, while putting the REAL call —
      // including the params — in the text content as `<tool_call>{...}` (or
      // Kimi's own special tokens). If any native call came back with empty
      // params, parse the text too and use the richer result. Without this, the
      // empty native call wins and every tool fails with "$.path required" even
      // though the correct args were sitting right there in the text.
      const anyEmpty = fromNative.calls.some(
        (c) => !c.params || typeof c.params !== "object" || Object.keys(c.params).length === 0,
      );
      if (!anyEmpty) return fromNative;

      const fromText = textProtocolExtractor.extract(modelOutput);
      if (fromText.calls.length === 0) return fromNative; // nothing better in text

      // Merge: for each native call, prefer a text-parsed call of the SAME name
      // that actually has params. Fall back to leftover text calls by position.
      const textByName = new Map<string, ParsedToolCall[]>();
      for (const c of fromText.calls) {
        const list = textByName.get(c.name) ?? [];
        list.push(c);
        textByName.set(c.name, list);
      }
      const merged: ParsedToolCall[] = fromNative.calls.map((nc) => {
        const hasParams = nc.params && Object.keys(nc.params).length > 0;
        if (hasParams) return nc;
        // Replace this empty native call with a same-named text call that has params.
        const replacement = textByName.get(nc.name)?.shift();
        return replacement ?? nc;
      });
      return { calls: merged, text: fromText.text || fromNative.text, done: fromNative.done };
    }
    return textProtocolExtractor.extract(modelOutput);
  },
};

export function resolveExtractor(strategy: ExtractStrategy | CallExtractor): CallExtractor {
  if (typeof strategy !== "string") return strategy;
  switch (strategy) {
    case "native-tools":
      return nativeToolsExtractor;
    case "text-protocol":
      return textProtocolExtractor;
    case "auto":
    default:
      return autoExtractor;
  }
}
