import { describe, it, expect } from "vitest";
import { TypedEmitter } from "./emitter.js";
import { createBridgeServer, connectBridge, defaultBridgeAddress } from "./bridge.js";

interface MyEvents {
  ping: { n: number };
  done: void;
}

describe("TypedEmitter", () => {
  it("delivers typed payloads to subscribers", () => {
    const em = new TypedEmitter<MyEvents>();
    const seen: number[] = [];
    em.on("ping", (p) => seen.push(p.n));
    em.emit("ping", { n: 1 });
    em.emit("ping", { n: 2 });
    expect(seen).toEqual([1, 2]);
  });

  it("unsubscribes via the returned fn", () => {
    const em = new TypedEmitter<MyEvents>();
    const seen: number[] = [];
    const off = em.on("ping", (p) => seen.push(p.n));
    em.emit("ping", { n: 1 });
    off();
    em.emit("ping", { n: 2 });
    expect(seen).toEqual([1]);
  });

  it("once fires a single time", () => {
    const em = new TypedEmitter<MyEvents>();
    let count = 0;
    em.once("ping", () => count++);
    em.emit("ping", { n: 1 });
    em.emit("ping", { n: 2 });
    expect(count).toBe(1);
  });

  it("streams events as an async iterable until aborted", async () => {
    const em = new TypedEmitter<MyEvents>();
    const ac = new AbortController();
    const collected: number[] = [];

    const consume = (async () => {
      for await (const p of em.stream("ping", { signal: ac.signal })) {
        collected.push(p.n);
        if (p.n === 3) ac.abort();
      }
    })();

    em.emit("ping", { n: 1 });
    em.emit("ping", { n: 2 });
    em.emit("ping", { n: 3 });
    await consume;
    expect(collected).toEqual([1, 2, 3]);
  });
});

describe("cross-process bridge", () => {
  it("round-trips messages between server and client", async () => {
    // Use a unix socket path even on win (named pipe) via the default helper.
    const address = defaultBridgeAddress(`test-${process.pid}`);
    const server = await createBridgeServer({ path: address });

    const fromClient: unknown[] = [];
    const fromServer: unknown[] = [];
    server.onMessage((m) => fromClient.push(m.payload));

    const client = await connectBridge(address);
    client.onMessage((m) => fromServer.push(m.payload));

    client.send({ event: "hello", payload: { a: 1 } });
    await new Promise((r) => setTimeout(r, 50));
    server.send({ event: "reply", payload: { b: 2 } });
    await new Promise((r) => setTimeout(r, 50));

    expect(fromClient).toEqual([{ a: 1 }]);
    expect(fromServer).toEqual([{ b: 2 }]);

    await client.close();
    await server.close();
  });
});
