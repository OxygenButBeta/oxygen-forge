type Listener<T> = (payload: T) => void;

/**
 * A tiny, dependency-free, fully-typed pub/sub.
 * `TEvents` maps event name → payload type, so on/emit are type-checked.
 *
 * No global state — instantiate one per subsystem.
 */
export class TypedEmitter<TEvents extends Record<string, unknown>> {
  private listeners = new Map<keyof TEvents, Set<Listener<any>>>();

  /** Subscribe. Returns an unsubscribe function. */
  on<K extends keyof TEvents>(event: K, cb: Listener<TEvents[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(cb);
    return () => this.off(event, cb);
  }

  /** Subscribe for a single emission. */
  once<K extends keyof TEvents>(event: K, cb: Listener<TEvents[K]>): () => void {
    const off = this.on(event, (payload) => {
      off();
      cb(payload);
    });
    return off;
  }

  off<K extends keyof TEvents>(event: K, cb: Listener<TEvents[K]>): void {
    this.listeners.get(event)?.delete(cb);
  }

  emit<K extends keyof TEvents>(event: K, payload: TEvents[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    // copy to tolerate unsubscribe-during-emit
    for (const cb of [...set]) cb(payload);
  }

  /** Remove all listeners (optionally for a single event). */
  removeAll(event?: keyof TEvents): void {
    if (event === undefined) this.listeners.clear();
    else this.listeners.delete(event);
  }

  /**
   * Consume an event as an async iterable: `for await (const p of em.stream("x"))`.
   * Ends when the optional signal aborts.
   */
  stream<K extends keyof TEvents>(
    event: K,
    opts: { signal?: AbortSignal } = {},
  ): AsyncIterable<TEvents[K]> {
    const queue: TEvents[K][] = [];
    let resolveNext: ((r: IteratorResult<TEvents[K]>) => void) | null = null;
    let done = false;

    const push = (payload: TEvents[K]) => {
      if (resolveNext) {
        resolveNext({ value: payload, done: false });
        resolveNext = null;
      } else {
        queue.push(payload);
      }
    };
    const finish = () => {
      done = true;
      if (resolveNext) {
        resolveNext({ value: undefined as never, done: true });
        resolveNext = null;
      }
    };

    const off = this.on(event, push);
    if (opts.signal) {
      if (opts.signal.aborted) finish();
      else opts.signal.addEventListener("abort", finish, { once: true });
    }

    return {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<TEvents[K]>> {
            if (queue.length) return Promise.resolve({ value: queue.shift()!, done: false });
            if (done) return Promise.resolve({ value: undefined as never, done: true });
            return new Promise((resolve) => (resolveNext = resolve));
          },
          return(): Promise<IteratorResult<TEvents[K]>> {
            off();
            finish();
            return Promise.resolve({ value: undefined as never, done: true });
          },
        };
      },
    };
  }
}
