/** Base error for any provider-side failure. */
export class ProviderError extends Error {
  readonly status?: number;
  readonly body?: string;
  constructor(message: string, opts: { status?: number; body?: string } = {}) {
    super(message);
    this.name = "ProviderError";
    this.status = opts.status;
    this.body = opts.body;
  }
}

/** HTTP 429 / rate limited. */
export class RateLimitError extends ProviderError {
  readonly retryAfterMs?: number;
  constructor(message: string, opts: { status?: number; body?: string; retryAfterMs?: number } = {}) {
    super(message, opts);
    this.name = "RateLimitError";
    this.retryAfterMs = opts.retryAfterMs;
  }
}

/** HTTP 401/403 / bad or missing API key. */
export class AuthError extends ProviderError {
  constructor(message: string, opts: { status?: number; body?: string } = {}) {
    super(message, opts);
    this.name = "AuthError";
  }
}

/**
 * The request timed out. `kind` distinguishes a total-time budget from the
 * idle watchdog (no bytes received for N ms) — the latter is the one that
 * matters most for streaming over unreliable free endpoints.
 */
export class TimeoutError extends ProviderError {
  readonly kind: "idle" | "total";
  constructor(kind: "idle" | "total", timeoutMs: number) {
    super(`Request timed out (${kind}) after ${timeoutMs}ms`);
    this.name = "TimeoutError";
    this.kind = kind;
  }
}
