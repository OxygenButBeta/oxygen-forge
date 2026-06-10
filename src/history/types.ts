/**
 * Conversation history types.
 *
 * A `Session` is one conversation; it remembers the model + workspace it was
 * started against and its generation params, so reopening it restores the exact
 * setup. `StoredMessage` is one turn in that conversation.
 *
 * These are persistence shapes — deliberately flat and serialisable. The role
 * set mirrors the NIM `ChatMessage` roles plus the separate reasoning channel
 * some models emit, which the UI shows collapsibly.
 */

export type MessageRole = "system" | "user" | "assistant" | "tool";

/** The interaction mode a session was used in (mirrors the app's two modes). */
export type SessionMode = "ask" | "agent";

export interface Session {
  id: string;
  title: string;
  /** Model id this session talks to (e.g. "meta/llama-3.3-70b-instruct"). */
  modelId: string | null;
  /** Absolute workspace root this session is scoped to. */
  workspaceRoot: string | null;
  mode: SessionMode;
  /** Generation params snapshot for this session. */
  temperature: number;
  maxTokens: number;
  reasoning: boolean;
  /** Epoch millis. */
  createdAt: number;
  updatedAt: number;
  /** Number of messages (maintained for cheap list rendering). */
  messageCount: number;
}

export interface StoredMessage {
  id: number;
  sessionId: string;
  role: MessageRole;
  content: string;
  /** Separate reasoning-channel text (assistant only), if the model emitted it. */
  reasoning?: string;
  /** Optional tool name (for role: "tool"). */
  name?: string;
  /** Optional tool_call_id correlation (for role: "tool"). */
  toolCallId?: string;
  createdAt: number;
}

/** Fields needed to create a session; the store fills in id/timestamps/counts. */
export interface NewSession {
  id: string;
  title?: string;
  modelId?: string | null;
  workspaceRoot?: string | null;
  mode?: SessionMode;
  temperature?: number;
  maxTokens?: number;
  reasoning?: boolean;
}

/** Fields you can patch on an existing session. */
export interface SessionPatch {
  title?: string;
  modelId?: string | null;
  workspaceRoot?: string | null;
  mode?: SessionMode;
  temperature?: number;
  maxTokens?: number;
  reasoning?: boolean;
}

/** A message to append; the store assigns id + createdAt. */
export interface NewMessage {
  role: MessageRole;
  content: string;
  reasoning?: string;
  name?: string;
  toolCallId?: string;
}

export interface GetMessagesOptions {
  /** Return at most this many messages (default 500 — the in-RAM tail cap). */
  limit?: number;
  /**
   * Return messages with id strictly less than this — for lazy "load older"
   * paging as the user scrolls back. Omit to get the most recent `limit`.
   */
  before?: number;
}
