import { ProviderError, RateLimitError, AuthError } from "./errors.js";

export const DEFAULT_CHAT_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const DEFAULT_IMAGE_BASE_URL = "https://ai.api.nvidia.com/v1";

/** Map a non-OK HTTP response to the right typed error. Reads the body once. */
export async function errorForResponse(res: Response): Promise<ProviderError> {
  let body = "";
  try {
    body = await res.text();
  } catch {
    /* ignore */
  }
  if (res.status === 401 || res.status === 403) {
    return new AuthError(`Authentication failed (${res.status})`, { status: res.status, body });
  }
  if (res.status === 429) {
    const retryAfter = res.headers.get("retry-after");
    const retryAfterMs = retryAfter ? Number.parseFloat(retryAfter) * 1000 : undefined;
    return new RateLimitError(`Rate limited (429)`, { status: res.status, body, retryAfterMs });
  }
  if (res.status === 404) {
    // The model id isn't a chat-completions endpoint (e.g. an embedding, safety,
    // rerank, or media model), or isn't available to this key. Make that legible.
    return new ProviderError(
      `Model not found or not a chat model (404). This model id may not support chat completions — pick another model.`,
      { status: res.status, body },
    );
  }
  return new ProviderError(`Provider error (${res.status})`, { status: res.status, body });
}

/**
 * Combine an external AbortSignal with an internal one (for timeouts).
 * Returns a signal that aborts when either does, plus a cleanup fn.
 */
export function linkSignals(
  external: AbortSignal | undefined,
  internal: AbortController,
): () => void {
  if (!external) return () => {};
  if (external.aborted) {
    internal.abort(external.reason);
    return () => {};
  }
  const onAbort = () => internal.abort(external.reason);
  external.addEventListener("abort", onAbort, { once: true });
  return () => external.removeEventListener("abort", onAbort);
}
