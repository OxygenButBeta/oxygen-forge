import type { Workspace } from "../fs/index.js";
import type { JSONSchema } from "./schema.js";

export interface ToolContext {
  workspace?: Workspace;
  signal: AbortSignal;
  /** Emit a custom agent event from inside a tool handler. */
  emit: (event: AgentEvent) => void;
}

export interface ToolDefinition<P = any, R = any> {
  name: string;
  description: string;
  /** JSON Schema for params (validated before the handler runs). */
  parameters: JSONSchema;
  handler: (params: P, ctx: ToolContext) => Promise<R>;
}

export interface ParsedToolCall {
  id: string;
  name: string;
  params: unknown;
}

/** Shape of a native tool call returned by an OpenAI-style API. */
export interface NativeToolCall {
  id: string;
  function: { name: string; arguments: string };
}

export type AgentDoneReason =
  | "model-signaled-done"
  | "max-steps"
  | "token-budget"
  | "aborted";

export type AgentEvent =
  | { type: "model-thinking"; text: string }
  | { type: "model-message"; text: string }
  /** Live liveness signal while a model call streams: total chars received so far. */
  | { type: "model-progress"; chars: number }
  | { type: "tool-call"; call: ParsedToolCall }
  | { type: "tool-result"; name: string; result: unknown }
  | { type: "tool-error"; name: string; error: string }
  | { type: "error"; error: string }
  | { type: "done"; reason: AgentDoneReason; finalText: string };

export type AgentDoneEvent = Extract<AgentEvent, { type: "done" }>;
