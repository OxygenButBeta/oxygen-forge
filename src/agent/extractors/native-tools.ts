import type { ParsedToolCall, NativeToolCall } from "../types.js";
import type { CallExtractor, ExtractionResult } from "./index.js";
import { parseLooseJson, stripProtocolNoise } from "./text-protocol.js";

let counter = 0;
function nextId(): string {
  counter += 1;
  return `native_${counter}`;
}

/**
 * Extracts tool calls from the model's native `tool_calls` array (OpenAI-style).
 * Use only with models whose native function-calling is reliable.
 * The model output text is treated as the final message when no calls present.
 */
export const nativeToolsExtractor: CallExtractor = {
  // No prompt augmentation — native tools are passed via the request `tools` field.
  extract(modelOutput: string, native?: NativeToolCall[]): ExtractionResult {
    const calls: ParsedToolCall[] = (native ?? []).map((tc) => ({
      id: tc.id || nextId(),
      name: tc.function.name,
      params: parseLooseJson(tc.function.arguments) ?? {},
    }));
    // Models like Kimi DUPLICATE the tool call as `<tool_call>{...}` text and
    // leak `</think>` reasoning into the content — strip all protocol noise so
    // the chat only shows the actual message.
    const text = stripProtocolNoise(modelOutput);
    return {
      calls,
      text,
      // Native protocol: no tool calls means the model is done talking.
      done: calls.length === 0 ? text : undefined,
    };
  },
};
