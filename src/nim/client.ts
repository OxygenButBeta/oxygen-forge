import {
  streamChat,
  chat,
  type StreamChatParams,
  type ChatDelta,
  type ChatResult,
} from "./stream-chat.js";
import { generateImage, type GenerateImageParams, type ImageResult } from "./image.js";
import { DEFAULT_CHAT_BASE_URL, errorForResponse } from "./http.js";
import type { NimModelInfo } from "./catalog.js";
import { ProviderError } from "./errors.js";
import { globalRateLimiter } from "./rate-limit.js";

export interface NimClientConfig {
  apiKey: string;
  baseUrl?: string;
  imageBaseUrl?: string;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  /** Default signal applied to all calls (per-call signal overrides). */
  signal?: AbortSignal;
  /**
   * Optional fallback. If a streaming/chat call fails with a provider error,
   * retry once with these overrides (e.g. a more reliable model or base URL).
   */
  fallback?: { model?: string; baseUrl?: string };
}

type ClientStreamParams = Omit<StreamChatParams, "apiKey">;
type ClientChatParams = Omit<StreamChatParams, "apiKey">;
type ClientImageParams = Omit<GenerateImageParams, "apiKey">;

/**
 * A configured NIM client. Holds the apiKey + defaults so call sites stay terse.
 * All methods also exist as standalone functions if you prefer not to instantiate.
 */
export class NimClient {
  private readonly config: NimClientConfig;

  constructor(config: NimClientConfig) {
    this.config = config;
  }

  private applyDefaults<T extends Partial<StreamChatParams>>(params: T): T {
    return {
      idleTimeoutMs: this.config.idleTimeoutMs,
      totalTimeoutMs: this.config.totalTimeoutMs,
      baseUrl: this.config.baseUrl,
      signal: this.config.signal,
      ...params,
      apiKey: this.config.apiKey,
    } as T;
  }

  /** Stream deltas (content + reasoning). Yields each ChatDelta. */
  async *streamChat(params: ClientStreamParams): AsyncGenerator<ChatDelta, void, void> {
    const full = this.applyDefaults(params) as StreamChatParams;
    yield* streamChat(full);
  }

  /** Non-streaming convenience. Applies the fallback path on provider errors. */
  async chat(params: ClientChatParams): Promise<ChatResult> {
    const full = this.applyDefaults(params) as StreamChatParams;
    try {
      return await chat(full);
    } catch (err) {
      if (err instanceof ProviderError && this.config.fallback) {
        return chat({
          ...full,
          model: this.config.fallback.model ?? full.model,
          baseUrl: this.config.fallback.baseUrl ?? full.baseUrl,
        });
      }
      throw err;
    }
  }

  async generateImage(params: ClientImageParams): Promise<ImageResult> {
    return generateImage({
      totalTimeoutMs: this.config.totalTimeoutMs,
      baseUrl: this.config.imageBaseUrl,
      signal: this.config.signal,
      ...params,
      apiKey: this.config.apiKey,
    } as GenerateImageParams);
  }

  /**
   * Query the live /models endpoint. Returns minimal info (id only is
   * guaranteed). NON-chat models (embeddings, safety/guard, rerank, parse,
   * vision/audio/video media models, etc.) are filtered out by default so they
   * don't appear as pickable chat models and 404 on /chat/completions. Pass
   * `{ all: true }` to get the raw, unfiltered list.
   */
  async listModels(opts: { all?: boolean } = {}): Promise<NimModelInfo[]> {
    const baseUrl = this.config.baseUrl ?? DEFAULT_CHAT_BASE_URL;
    await globalRateLimiter.acquire(this.config.signal);
    const res = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${this.config.apiKey}` },
      signal: this.config.signal,
    });
    if (!res.ok) throw await errorForResponse(res);
    const json: any = await res.json();
    const data: any[] = Array.isArray(json?.data) ? json.data : [];
    const ids = data.map((m) => String(m.id));
    const chatIds = opts.all ? ids : ids.filter(isLikelyChatModel);
    return chatIds.map((id) => ({
      id,
      label: id,
      contextWindow: 0,
      supportsReasoning: inferReasoning(id),
      supportsTools: false,
      supportsImages: inferVision(id),
      speed: "medium",
      quality: "good",
      notes: "from live /models endpoint",
    }));
  }
}

/**
 * Heuristic: is this model id a text chat-completions model (vs. an embedding,
 * safety/guard, rerank, parse, or media model that 404s on /chat/completions)?
 * NIM's /models lists everything; only chat models belong in a chat picker.
 */
export function isLikelyChatModel(id: string): boolean {
  const s = id.toLowerCase();
  // Exclude by clear non-chat signals in the id (substring match).
  const EXCLUDE = [
    "embed", "embedding", "rerank", "reranker", "retriever",
    "content-safety", "safety-guard", "safetyguard", "llama-guard", "guard",
    "gliner", "pii",
    "parse", "ocr",
    "tts", "stt", "asr", "voice", "speech", "riva", "magpie", "studio-voice",
    "background-noise", "noise-removal", "speaker",
    "cosmos", "video", "predict", "transfer", "sparsedrive", "bevformer",
    "streampetr", "synthetic-video", "detector",
    "esm", "esmfold", "protein", "molmim", "diffdock", "rfdiffusion",
    "flux", "sdxl", "stable-diffusion", "sana", "image-gen",
    "reward", "calibration", "ising",
    "nemoretriever", "nv-embed", "nv-rerank", "nv-embedcode",
  ];
  if (EXCLUDE.some((kw) => s.includes(kw))) return false;
  return true;
}

/** Heuristic: does this id look like a reasoning/thinking model? */
export function inferReasoning(id: string): boolean {
  const s = id.toLowerCase();
  return (
    s.includes("reason") ||
    s.includes("thinking") ||
    s.includes("deepseek-r1") ||
    s.includes("deepseek-v3") ||
    s.includes("deepseek-v4") ||
    s.includes("qwq") ||
    /nemotron-3/.test(s) ||           // nemotron-3 family streams reasoning
    s.includes("nemotron-super") ||
    s.includes("nemotron-ultra") ||
    s.includes("gpt-oss") ||
    s.includes("glm-5") || s.includes("glm5") ||
    s.includes("kimi-k2") ||
    s.includes("minimax-m") ||
    s.includes("step-3") ||
    s.includes("magistral")
  );
}

/** Heuristic: does this id look like a vision (image-input) model? */
export function inferVision(id: string): boolean {
  const s = id.toLowerCase();
  return (
    s.includes("vision") ||
    s.includes("-vl") ||
    s.includes("vl-") ||
    s.includes("multimodal") ||
    s.includes("omni") ||
    s.includes("maverick") ||      // llama-4 maverick is multimodal
    s.includes("gemma-3") ||       // gemma 3/3n accept images
    s.includes("paligemma") ||
    s.includes("phi-4-multimodal") ||
    s.includes("llama-3.2-11b-vision") ||
    s.includes("llama-3.2-90b-vision")
  );
}
