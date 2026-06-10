/**
 * A sliding-window rate limiter for NIM API calls.
 *
 * NVIDIA's hosted endpoints enforce a requests-per-minute cap (e.g. 40 RPM).
 * Tool-using agents fire calls back-to-back and overflow it easily, so every
 * outgoing chat/stream/probe call passes through here first. The limiter records
 * the timestamp of each granted request; when the trailing 60s window is full it
 * waits until the oldest request ages out, then proceeds.
 *
 * It's a process-wide singleton (see `globalRateLimiter`) so that *all* callers —
 * agent steps, chat turns, title generation, model probes — share one budget and
 * nothing can bypass it by constructing a fresh client.
 */
export interface RateLimiterOptions {
  /** Max requests allowed within the window. */
  maxRequests: number;
  /** Window length in ms (default 60_000). */
  windowMs?: number;
}

export type ThrottleListener = (info: { waitMs: number; queued: number }) => void;

export class RateLimiter {
  private maxRequests: number;
  private windowMs: number;
  /** Timestamps (ms) of granted requests within the current window. */
  private hits: number[] = [];
  /** FIFO of waiters released as slots free up. */
  private queue: Array<() => void> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<ThrottleListener>();

  constructor(opts: RateLimiterOptions) {
    this.maxRequests = Math.max(1, opts.maxRequests);
    this.windowMs = opts.windowMs ?? 60_000;
  }

  /** Update the cap at runtime (e.g. from a user setting). */
  configure(opts: Partial<RateLimiterOptions>) {
    if (opts.maxRequests != null) this.maxRequests = Math.max(1, opts.maxRequests);
    if (opts.windowMs != null) this.windowMs = opts.windowMs;
    this.pump();
  }

  /** Subscribe to throttle notifications (when a call has to wait). Returns an unsubscribe fn. */
  onThrottle(listener: ThrottleListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** How many requests are currently used in the trailing window. */
  used(): number {
    this.evict(Date.now());
    return this.hits.length;
  }

  /**
   * Acquire a slot, waiting if the window is full. Resolves immediately when
   * there's headroom. While waiting, throttle listeners are notified with the
   * estimated wait. An aborted signal rejects the wait.
   */
  acquire(signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("aborted"));
        return;
      }
      const tryGrant = () => {
        const now = Date.now();
        this.evict(now);
        if (this.hits.length < this.maxRequests) {
          this.hits.push(now);
          cleanup();
          resolve();
          return true;
        }
        return false;
      };

      const onAbort = () => {
        cleanup();
        // Remove from queue if still waiting.
        const idx = this.queue.indexOf(grantWaiter);
        if (idx !== -1) this.queue.splice(idx, 1);
        reject(new Error("aborted"));
      };
      const cleanup = () => signal?.removeEventListener("abort", onAbort);

      const grantWaiter = () => {
        if (tryGrant()) return;
        // Still full — re-queue and keep the pump going.
        this.queue.unshift(grantWaiter);
        this.pump();
      };

      if (tryGrant()) return;

      signal?.addEventListener("abort", onAbort, { once: true });
      this.queue.push(grantWaiter);
      // Notify how long until the next slot frees up.
      this.notify();
      this.pump();
    });
  }

  /**
   * Force the window to look "full" for the next `ms`, so callers hold off after
   * a server 429 (whose exact cause/window we can't see). Implemented by seeding
   * the window with synthetic hits dated into the near future.
   */
  penalize(ms: number) {
    const releaseAt = Date.now() + ms;
    // A future-dated hit won't be evicted until `releaseAt + windowMs`, but the
    // pump computes wait from hits[0]; seed exactly enough to block until then.
    const future = releaseAt - this.windowMs;
    this.hits = [];
    for (let i = 0; i < this.maxRequests; i++) this.hits.push(future);
    this.pump();
  }

  /** Manually fire throttle listeners with a known wait (e.g. after a 429). */
  notifyThrottle(waitMs: number) {
    for (const l of this.listeners) {
      try {
        l({ waitMs, queued: this.queue.length });
      } catch {
        /* ignore */
      }
    }
  }

  /** Drop timestamps older than the window. */
  private evict(now: number) {
    const cutoff = now - this.windowMs;
    while (this.hits.length && this.hits[0]! <= cutoff) this.hits.shift();
  }

  /** Schedule a release for when the oldest hit ages out, then drain the queue. */
  private pump() {
    if (this.timer || this.queue.length === 0) return;
    const now = Date.now();
    this.evict(now);
    if (this.hits.length < this.maxRequests) {
      // A slot is free now — release the next waiter on the next tick.
      const next = this.queue.shift();
      if (next) next();
      // Keep going if more waiters remain.
      if (this.queue.length) this.pump();
      return;
    }
    const waitMs = Math.max(10, this.hits[0]! + this.windowMs - now + 5);
    this.timer = setTimeout(() => {
      this.timer = null;
      const next = this.queue.shift();
      if (next) next();
      if (this.queue.length) this.pump();
    }, waitMs);
  }

  private notify() {
    if (this.listeners.size === 0) return;
    const now = Date.now();
    this.evict(now);
    const waitMs =
      this.hits.length >= this.maxRequests && this.hits.length
        ? Math.max(0, this.hits[0]! + this.windowMs - now)
        : 0;
    for (const l of this.listeners) {
      try {
        l({ waitMs, queued: this.queue.length });
      } catch {
        /* ignore listener errors */
      }
    }
  }
}

// Process-wide limiter shared by every NIM call. Default keeps headroom under a
// 40 RPM cap. Tune via `globalRateLimiter.configure({ maxRequests })`.
export const globalRateLimiter = new RateLimiter({ maxRequests: 35, windowMs: 60_000 });

/**
 * Per-model limiters. NVIDIA's RPM cap is enforced PER MODEL, and different
 * models have different ceilings — so a single global limiter is too blunt
 * (it either over-throttles fast models or under-throttles tight ones). Each
 * model id gets its own sliding window; calls to different models don't compete.
 * The 429-retry in stream-chat.ts is the real backstop when a ceiling is unknown.
 */
const perModelLimiters = new Map<string, RateLimiter>();
let perModelMax = 35;
let perModelThrottle: ThrottleListener | null = null;

export function rateLimiterForModel(model: string): RateLimiter {
  let lim = perModelLimiters.get(model);
  if (!lim) {
    lim = new RateLimiter({ maxRequests: perModelMax, windowMs: 60_000 });
    if (perModelThrottle) lim.onThrottle(perModelThrottle);
    perModelLimiters.set(model, lim);
  }
  return lim;
}

/** Set the per-model RPM cap for all current + future model limiters. */
export function configurePerModelRpm(maxRequests: number) {
  perModelMax = Math.max(1, maxRequests);
  for (const lim of perModelLimiters.values()) lim.configure({ maxRequests: perModelMax });
}

/** Subscribe to throttling across ALL per-model limiters. */
export function onAnyModelThrottle(listener: ThrottleListener): () => void {
  perModelThrottle = listener;
  for (const lim of perModelLimiters.values()) lim.onThrottle(listener);
  return () => {
    perModelThrottle = null;
  };
}
