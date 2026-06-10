import net from "node:net";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";

export interface BridgeMessage {
  event: string;
  payload: unknown;
}

export interface BridgeServer {
  /** The address clients connect to (pipe name or socket path). */
  address: string;
  /** Subscribe to messages from any connected client. Returns unsubscribe. */
  onMessage(cb: (msg: BridgeMessage) => void): () => void;
  /** Broadcast a message to all connected clients. */
  send(msg: BridgeMessage): void;
  close(): Promise<void>;
}

export interface BridgeClient {
  send(msg: BridgeMessage): void;
  onMessage(cb: (msg: BridgeMessage) => void): () => void;
  close(): Promise<void>;
}

/**
 * Build a platform-appropriate IPC address.
 * Windows → named pipe (\\.\pipe\name). POSIX → unix socket in tmpdir.
 */
export function defaultBridgeAddress(name = `oxygen-forge-${randomBytes(6).toString("hex")}`): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\${name}`;
  }
  return path.join(os.tmpdir(), `${name}.sock`);
}

/**
 * Cross-process event bridge using newline-delimited JSON over a local socket.
 * Dependency-light (node:net only). Optional — most apps stay in-process with
 * TypedEmitter; reach for this when a tool runs in a child process (or a
 * grandchild MCP server) and needs to stream events back to a parent.
 */
export function createBridgeServer(opts: { path?: string } = {}): Promise<BridgeServer> {
  const address = opts.path ?? defaultBridgeAddress();
  const subscribers = new Set<(msg: BridgeMessage) => void>();
  const sockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    sockets.add(socket);
    let buf = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      buf = drainLines(buf, (msg) => subscribers.forEach((cb) => cb(msg)));
    });
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
  });

  return new Promise<BridgeServer>((resolve, reject) => {
    server.once("error", reject);
    server.listen(address, () => {
      server.removeListener("error", reject);
      resolve({
        address,
        onMessage(cb) {
          subscribers.add(cb);
          return () => subscribers.delete(cb);
        },
        send(msg) {
          const line = JSON.stringify(msg) + "\n";
          for (const s of sockets) s.write(line);
        },
        close() {
          return new Promise<void>((res) => {
            for (const s of sockets) s.destroy();
            sockets.clear();
            subscribers.clear();
            server.close(() => res());
          });
        },
      });
    });
  });
}

export function connectBridge(address: string): Promise<BridgeClient> {
  const subscribers = new Set<(msg: BridgeMessage) => void>();
  return new Promise<BridgeClient>((resolve, reject) => {
    const socket = net.createConnection(address);
    let buf = "";
    socket.setEncoding("utf8");
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.removeListener("error", reject);
      socket.on("data", (chunk: string) => {
        buf += chunk;
        buf = drainLines(buf, (msg) => subscribers.forEach((cb) => cb(msg)));
      });
      resolve({
        send(msg) {
          socket.write(JSON.stringify(msg) + "\n");
        },
        onMessage(cb) {
          subscribers.add(cb);
          return () => subscribers.delete(cb);
        },
        close() {
          return new Promise<void>((res) => {
            subscribers.clear();
            socket.end(() => res());
          });
        },
      });
    });
  });
}

/** Consume complete newline-terminated JSON messages, return the leftover. */
function drainLines(buf: string, onMsg: (msg: BridgeMessage) => void): string {
  let idx: number;
  while ((idx = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (line.trim().length === 0) continue;
    try {
      onMsg(JSON.parse(line) as BridgeMessage);
    } catch {
      /* skip malformed line */
    }
  }
  return buf;
}
