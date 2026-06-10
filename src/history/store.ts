import Database from "better-sqlite3";
import { SessionNotFoundError } from "./errors.js";
import type {
  Session,
  StoredMessage,
  NewSession,
  SessionPatch,
  NewMessage,
  GetMessagesOptions,
  SessionMode,
  MessageRole,
} from "./types.js";

/**
 * Persistent conversation history backed by SQLite (better-sqlite3, synchronous).
 *
 * Design goals:
 *   - Full history kept on disk forever; the caller (UI) holds only the visible
 *     tail in memory. `getMessages` pages with `before`/`limit` so scrolling back
 *     lazy-loads older turns instead of loading a whole conversation at once.
 *   - Cheap session-list rendering: messageCount is denormalised onto the session
 *     row and kept in sync inside the same transaction as appends/deletes.
 *   - WAL mode for concurrent read while writing, and resilience to crashes.
 *
 * This is synchronous on purpose: better-sqlite3 is fast enough that wrapping it
 * in promises only adds latency. Callers in an async context can simply await
 * nothing — or wrap calls if they prefer a uniform async surface.
 */
export interface HistoryStoreOptions {
  /** Open read-only (for inspection). Default false. */
  readonly?: boolean;
}

interface SessionRow {
  id: string;
  title: string;
  model_id: string | null;
  workspace_root: string | null;
  mode: string;
  temperature: number;
  max_tokens: number;
  reasoning: number;
  created_at: number;
  updated_at: number;
  message_count: number;
}

interface MessageRow {
  id: number;
  session_id: string;
  role: string;
  content: string;
  reasoning: string | null;
  name: string | null;
  tool_call_id: string | null;
  created_at: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL DEFAULT 'New chat',
  model_id      TEXT,
  workspace_root TEXT,
  mode          TEXT NOT NULL DEFAULT 'ask',
  temperature   REAL NOT NULL DEFAULT 0.6,
  max_tokens    INTEGER NOT NULL DEFAULT 4096,
  reasoning     INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role         TEXT NOT NULL,
  content      TEXT NOT NULL,
  reasoning    TEXT,
  name         TEXT,
  tool_call_id TEXT,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_session
  ON messages (session_id, id);
`;

export class HistoryStore {
  private db: Database.Database;

  constructor(dbPath: string, opts: HistoryStoreOptions = {}) {
    this.db = new Database(dbPath, { readonly: opts.readonly ?? false });
    if (!opts.readonly) {
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("foreign_keys = ON");
      this.db.exec(SCHEMA);
    }
  }

  /** Close the underlying database handle. */
  close(): void {
    this.db.close();
  }

  // ----- sessions -----

  createSession(input: NewSession, now: number): Session {
    const row: SessionRow = {
      id: input.id,
      title: input.title ?? "New chat",
      model_id: input.modelId ?? null,
      workspace_root: input.workspaceRoot ?? null,
      mode: input.mode ?? "ask",
      temperature: input.temperature ?? 0.6,
      max_tokens: input.maxTokens ?? 4096,
      reasoning: input.reasoning ? 1 : 0,
      created_at: now,
      updated_at: now,
      message_count: 0,
    };
    this.db
      .prepare(
        `INSERT INTO sessions
          (id, title, model_id, workspace_root, mode, temperature, max_tokens, reasoning, created_at, updated_at, message_count)
         VALUES
          (@id, @title, @model_id, @workspace_root, @mode, @temperature, @max_tokens, @reasoning, @created_at, @updated_at, @message_count)`,
      )
      .run(row);
    return rowToSession(row);
  }

  /** All sessions, most-recently-updated first. */
  listSessions(): Session[] {
    const rows = this.db
      .prepare(`SELECT * FROM sessions ORDER BY updated_at DESC`)
      .all() as SessionRow[];
    return rows.map(rowToSession);
  }

  getSession(id: string): Session | null {
    const row = this.db.prepare(`SELECT * FROM sessions WHERE id = ?`).get(id) as
      | SessionRow
      | undefined;
    return row ? rowToSession(row) : null;
  }

  updateSession(id: string, patch: SessionPatch, now: number): Session {
    const existing = this.getSession(id);
    if (!existing) throw new SessionNotFoundError(id);

    const merged: SessionPatch = {
      title: patch.title ?? existing.title,
      modelId: patch.modelId !== undefined ? patch.modelId : existing.modelId,
      workspaceRoot:
        patch.workspaceRoot !== undefined ? patch.workspaceRoot : existing.workspaceRoot,
      mode: patch.mode ?? existing.mode,
      temperature: patch.temperature ?? existing.temperature,
      maxTokens: patch.maxTokens ?? existing.maxTokens,
      reasoning: patch.reasoning ?? existing.reasoning,
    };

    this.db
      .prepare(
        `UPDATE sessions SET
          title = @title, model_id = @model_id, workspace_root = @workspace_root,
          mode = @mode, temperature = @temperature, max_tokens = @max_tokens,
          reasoning = @reasoning, updated_at = @updated_at
         WHERE id = @id`,
      )
      .run({
        id,
        title: merged.title,
        model_id: merged.modelId ?? null,
        workspace_root: merged.workspaceRoot ?? null,
        mode: merged.mode,
        temperature: merged.temperature,
        max_tokens: merged.maxTokens,
        reasoning: merged.reasoning ? 1 : 0,
        updated_at: now,
      });
    return this.getSession(id)!;
  }

  /** Rename convenience. */
  renameSession(id: string, title: string, now: number): Session {
    return this.updateSession(id, { title }, now);
  }

  deleteSession(id: string): void {
    // ON DELETE CASCADE removes the messages too.
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  // ----- messages -----

  /**
   * Append a message and bump the session's count + updatedAt, atomically.
   * Returns the stored message (with its assigned id).
   */
  appendMessage(sessionId: string, msg: NewMessage, now: number): StoredMessage {
    if (!this.getSession(sessionId)) throw new SessionNotFoundError(sessionId);

    const tx = this.db.transaction((): StoredMessage => {
      const info = this.db
        .prepare(
          `INSERT INTO messages
            (session_id, role, content, reasoning, name, tool_call_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          sessionId,
          msg.role,
          msg.content,
          msg.reasoning ?? null,
          msg.name ?? null,
          msg.toolCallId ?? null,
          now,
        );
      this.db
        .prepare(
          `UPDATE sessions
             SET message_count = message_count + 1, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, sessionId);
      return {
        id: Number(info.lastInsertRowid),
        sessionId,
        role: msg.role,
        content: msg.content,
        reasoning: msg.reasoning,
        name: msg.name,
        toolCallId: msg.toolCallId,
        createdAt: now,
      };
    });
    return tx();
  }

  /**
   * Page messages for a session in ascending id order.
   *
   * Without `before`: returns the LAST `limit` messages (the recent tail), still
   * in ascending order — ready to render bottom-anchored.
   * With `before`: returns the `limit` messages immediately older than that id,
   * for lazy "load earlier" scroll-back.
   */
  getMessages(sessionId: string, opts: GetMessagesOptions = {}): StoredMessage[] {
    const limit = opts.limit ?? 500;
    let rows: MessageRow[];
    if (opts.before !== undefined) {
      rows = this.db
        .prepare(
          `SELECT * FROM messages
            WHERE session_id = ? AND id < ?
            ORDER BY id DESC
            LIMIT ?`,
        )
        .all(sessionId, opts.before, limit) as MessageRow[];
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM messages
            WHERE session_id = ?
            ORDER BY id DESC
            LIMIT ?`,
        )
        .all(sessionId, limit) as MessageRow[];
    }
    // Fetched newest-first for the LIMIT to mean "most recent"; flip to ascending.
    return rows.reverse().map(rowToMessage);
  }

  /** Total messages in a session (the authoritative count). */
  countMessages(sessionId: string): number {
    const r = this.db
      .prepare(`SELECT COUNT(*) AS n FROM messages WHERE session_id = ?`)
      .get(sessionId) as { n: number };
    return r.n;
  }

  /** Replace the content/reasoning of an existing message (e.g. finalising a stream). */
  updateMessageContent(id: number, content: string, reasoning: string | undefined): void {
    this.db
      .prepare(`UPDATE messages SET content = ?, reasoning = ? WHERE id = ?`)
      .run(content, reasoning ?? null, id);
  }
}

function rowToSession(r: SessionRow): Session {
  return {
    id: r.id,
    title: r.title,
    modelId: r.model_id,
    workspaceRoot: r.workspace_root,
    mode: r.mode as SessionMode,
    temperature: r.temperature,
    maxTokens: r.max_tokens,
    reasoning: r.reasoning === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    messageCount: r.message_count,
  };
}

function rowToMessage(r: MessageRow): StoredMessage {
  return {
    id: r.id,
    sessionId: r.session_id,
    role: r.role as MessageRole,
    content: r.content,
    reasoning: r.reasoning ?? undefined,
    name: r.name ?? undefined,
    toolCallId: r.tool_call_id ?? undefined,
    createdAt: r.created_at,
  };
}
