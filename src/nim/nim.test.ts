import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { AddressInfo } from "node:net";
import { streamChat, chat } from "./stream-chat.js";
import { generateImage, snapImageDimensions } from "./image.js";
import { runLimited } from "./limiter.js";
import { getModel, NIM_MODELS } from "./catalog.js";
import { AuthError, RateLimitError, TimeoutError, ProviderError } from "./errors.js";

// A configurable fake NIM server.
type Handler = (req: IncomingMessage, res: ServerResponse) => void;
let server: Server;
let baseUrl: string;
let handler: Handler;

beforeAll(async () => {
  server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/v1`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function sseChunks(res: ServerResponse, frames: string[]) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const f of frames) res.write(f);
  res.end();
}

describe("streamChat", () => {
  it("surfaces content and reasoning deltas separately", async () => {
    handler = (_req, res) => {
      sseChunks(res, [
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "thinking..." } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hello" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: " world" } }] })}\n\n`,
        `data: [DONE]\n\n`,
      ]);
    };

    const deltas = [];
    for await (const d of streamChat({ apiKey: "k", model: "m", messages: [], baseUrl })) {
      deltas.push(d);
    }
    const content = deltas.map((d) => d.content ?? "").join("");
    const reasoning = deltas.map((d) => d.reasoning ?? "").join("");
    expect(content).toBe("Hello world");
    expect(reasoning).toBe("thinking...");
  });

  it("chat() accumulates into a full result", async () => {
    handler = (_req, res) => {
      sseChunks(res, [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "abc" } }] })}\n\n`,
        `data: [DONE]\n\n`,
      ]);
    };
    const r = await chat({ apiKey: "k", model: "m", messages: [], baseUrl });
    expect(r.content).toBe("abc");
  });

  it("tolerates split SSE frames across chunks", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: "split" } }] })}\n\n`;
      res.write(frame.slice(0, 10));
      setTimeout(() => {
        res.write(frame.slice(10));
        res.write("data: [DONE]\n\n");
        res.end();
      }, 20);
    };
    const r = await chat({ apiKey: "k", model: "m", messages: [], baseUrl });
    expect(r.content).toBe("split");
  });

  it("maps 401 to AuthError", async () => {
    handler = (_req, res) => {
      res.writeHead(401);
      res.end("no key");
    };
    await expect(
      chat({ apiKey: "bad", model: "m", messages: [], baseUrl }),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it("maps 429 to RateLimitError with retryAfter", async () => {
    handler = (_req, res) => {
      res.writeHead(429, { "retry-after": "2" });
      res.end("slow down");
    };
    try {
      await chat({ apiKey: "k", model: "m", messages: [], baseUrl });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(RateLimitError);
      expect((err as RateLimitError).retryAfterMs).toBe(2000);
    }
  });

  it("fires the idle watchdog on a stalled stream", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}\n\n`);
      // then go silent forever (no end) — idle watchdog must fire
    };
    try {
      const out: string[] = [];
      for await (const d of streamChat({
        apiKey: "k",
        model: "m",
        messages: [],
        baseUrl,
        idleTimeoutMs: 150,
      })) {
        if (d.content) out.push(d.content);
      }
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(TimeoutError);
      expect((err as TimeoutError).kind).toBe("idle");
    }
  });
});

describe("generateImage", () => {
  it("decodes base64 artifact into bytes", async () => {
    const png = Buffer.from("fake-png-bytes");
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ artifacts: [{ base64: png.toString("base64"), seed: 42 }] }));
    };
    const r = await generateImage({
      apiKey: "k",
      model: "flux.1-dev",
      prompt: "a cat",
      width: 1000, // should snap
      height: 1000,
      baseUrl,
    });
    expect(r.bytes.toString()).toBe("fake-png-bytes");
    expect(r.seed).toBe(42);
    expect(r.width % 64).toBe(0);
  });

  it("throws ProviderError when no artifact present", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ nope: true }));
    };
    await expect(
      generateImage({ apiKey: "k", model: "flux.1-dev", prompt: "x", baseUrl }),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("snapImageDimensions", () => {
  it("snaps to multiples of 64 within range", () => {
    expect(snapImageDimensions(1000, 1000)).toEqual({ width: 1024, height: 1024 });
    expect(snapImageDimensions(100, 100)).toEqual({ width: 256, height: 256 }); // clamp low
    expect(snapImageDimensions(5000, 5000)).toEqual({ width: 1344, height: 1344 }); // clamp high
  });
});

describe("runLimited", () => {
  it("returns settled results in order, never rejecting", async () => {
    const tasks = [
      () => Promise.resolve(1),
      () => Promise.reject(new Error("boom")),
      () => Promise.resolve(3),
    ];
    const results = await runLimited(tasks, 2);
    expect(results[0]).toEqual({ ok: true, value: 1 });
    expect(results[1]!.ok).toBe(false);
    expect(results[2]).toEqual({ ok: true, value: 3 });
  });

  it("respects concurrency limit", async () => {
    let active = 0;
    let maxActive = 0;
    const tasks = Array.from({ length: 10 }, () => async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return true;
    });
    await runLimited(tasks, 3);
    expect(maxActive).toBeLessThanOrEqual(3);
  });
});

describe("catalog", () => {
  it("looks up known models", () => {
    expect(getModel("deepseek-ai/deepseek-r1")?.supportsReasoning).toBe(true);
    expect(getModel("nonexistent")).toBeUndefined();
    expect(NIM_MODELS.length).toBeGreaterThan(0);
  });
});
