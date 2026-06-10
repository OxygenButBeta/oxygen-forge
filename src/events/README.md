# `oxygen-forge/events`

Shared plumbing: a tiny fully-typed pub/sub, plus an optional dependency-light cross-process bridge.

## TypedEmitter

```ts
import { TypedEmitter } from "oxygen-forge/events";

interface Events {
  progress: { pct: number };
  done: void;
}

const em = new TypedEmitter<Events>();
const off = em.on("progress", (p) => console.log(p.pct)); // p is typed
em.emit("progress", { pct: 50 });
off();

// Or consume as an async iterable:
for await (const p of em.stream("progress", { signal })) { /* ... */ }
```

No global state — instantiate one per subsystem. The other modules emit through this shape.

## Cross-process bridge (optional)

Newline-delimited JSON over a local socket: a **named pipe** on Windows, a **unix socket** on POSIX. Reach for it when a tool runs in a child process — or a grandchild MCP server — and needs to stream events back to a parent.

**Parent:**
```ts
import { createBridgeServer } from "oxygen-forge/events";

const server = await createBridgeServer();
console.log(server.address); // pass this to the child (env var / argv)
server.onMessage((m) => console.log("child said", m.event, m.payload));
// later: await server.close();
```

**Child (or grandchild):**
```ts
import { connectBridge } from "oxygen-forge/events";

const client = await connectBridge(process.env.BRIDGE_ADDRESS!);
client.send({ event: "progress", payload: { pct: 25 } });
```

Only depends on `node:net`. Malformed lines are skipped, not fatal.
