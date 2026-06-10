export interface NimModelInfo {
  /** The model id you pass to the API (e.g. "meta/llama-3.1-70b-instruct"). */
  id: string;
  /** Human-friendly label for UIs. */
  label: string;
  /** Max context window in tokens. */
  contextWindow: number;
  /** Streams a separate `reasoning_content` channel. */
  supportsReasoning: boolean;
  /** Reliable native function/tool calling (most NIM models are NOT — prefer the text protocol). */
  supportsTools: boolean;
  /** Accepts image inputs (vision). */
  supportsImages: boolean;
  speed: "fast" | "medium" | "slow";
  quality: "good" | "great" | "best";
  notes?: string;
}

/**
 * A static catalog of known-good NIM chat models with rough metadata.
 * This is intentionally hand-curated, not exhaustive — `listModels()` queries
 * the live /models endpoint for the full set. To add a model, append an entry.
 *
 * Values are best-effort and may drift; treat speed/quality as relative hints.
 */
export const NIM_MODELS: readonly NimModelInfo[] = [
  // ---- NVIDIA Nemotron 3 family (hybrid Mamba-Transformer MoE, reasoning) ----
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b",
    label: "Nemotron 3 Ultra 550B",
    contextWindow: 1_000_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "slow",
    quality: "best",
    notes: "Flagship agentic reasoning/coding model, 1M context. Streams reasoning.",
  },
  {
    id: "nvidia/nemotron-3-super-120b-a12b",
    label: "Nemotron 3 Super 120B",
    contextWindow: 1_000_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "best",
    notes: "Strong reasoning + coding, 1M context. A great default.",
  },
  {
    id: "nvidia/nemotron-3-nano-30b-a3b",
    label: "Nemotron 3 Nano 30B",
    contextWindow: 1_000_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "fast",
    quality: "great",
    notes: "Efficient MoE, fast reasoning + tool calling, 1M context.",
  },
  {
    id: "nvidia/llama-3.3-nemotron-super-49b-v1.5",
    label: "Llama 3.3 Nemotron Super 49B",
    contextWindow: 128_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "best",
    notes: "High-accuracy reasoning, tool calling, chat.",
  },
  {
    id: "nvidia/nvidia-nemotron-nano-9b-v2",
    label: "Nemotron Nano 9B v2",
    contextWindow: 128_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "fast",
    quality: "great",
    notes: "Hybrid Transformer-Mamba, thinking budget, agentic.",
  },

  // ---- Meta Llama ----
  {
    id: "meta/llama-3.3-70b-instruct",
    label: "Llama 3.3 70B Instruct",
    contextWindow: 128_000,
    supportsReasoning: false,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "best",
    notes: "Excellent general model with reliable tool calling.",
  },
  {
    id: "meta/llama-3.1-70b-instruct",
    label: "Llama 3.1 70B Instruct",
    contextWindow: 128_000,
    supportsReasoning: false,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "great",
    notes: "Solid general model. Native tools work but are inconsistent.",
  },
  {
    id: "meta/llama-3.1-8b-instruct",
    label: "Llama 3.1 8B Instruct",
    contextWindow: 128_000,
    supportsReasoning: false,
    supportsTools: false,
    supportsImages: false,
    speed: "fast",
    quality: "good",
    notes: "Cheap, fast workhorse.",
  },
  {
    id: "meta/llama-4-maverick-17b-128e-instruct",
    label: "Llama 4 Maverick 17B",
    contextWindow: 1_000_000,
    supportsReasoning: false,
    supportsTools: true,
    supportsImages: true,
    speed: "medium",
    quality: "great",
    notes: "Multimodal, multilingual 128-expert MoE. Accepts images.",
  },

  // ---- DeepSeek ----
  {
    id: "deepseek-ai/deepseek-v4-flash",
    label: "DeepSeek V4 Flash",
    contextWindow: 1_000_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "fast",
    quality: "best",
    notes: "284B MoE, 1M context, optimized for fast coding + agents.",
  },

  // ---- Qwen ----
  {
    id: "qwen/qwen3-coder-480b-a35b-instruct",
    label: "Qwen3 Coder 480B",
    contextWindow: 256_000,
    supportsReasoning: false,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "best",
    notes: "Top-tier agentic coding, 256K context.",
  },
  {
    id: "qwen/qwen3-next-80b-a3b-instruct",
    label: "Qwen3 Next 80B",
    contextWindow: 256_000,
    supportsReasoning: false,
    supportsTools: true,
    supportsImages: false,
    speed: "fast",
    quality: "great",
    notes: "Hybrid attention + sparse MoE, ultra-long context.",
  },

  // ---- OpenAI (open weights) ----
  {
    id: "openai/gpt-oss-120b",
    label: "GPT-OSS 120B",
    contextWindow: 128_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "best",
    notes: "MoE reasoning LLM (text-only).",
  },
  {
    id: "openai/gpt-oss-20b",
    label: "GPT-OSS 20B",
    contextWindow: 128_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "fast",
    quality: "great",
    notes: "Smaller MoE for efficient reasoning + math.",
  },

  // ---- Moonshot / Z.ai / MiniMax / Mistral ----
  {
    id: "moonshotai/kimi-k2.6",
    label: "Kimi K2.6",
    contextWindow: 256_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: true,
    speed: "medium",
    quality: "best",
    notes: "1T multimodal MoE for long-horizon coding + agentic tool use.",
  },
  {
    id: "z-ai/glm-5.1",
    label: "GLM-5.1",
    contextWindow: 200_000,
    supportsReasoning: true,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "best",
    notes: "Flagship for agentic workflows, coding, long-horizon reasoning.",
  },
  {
    id: "mistralai/mistral-medium-3.5-128b",
    label: "Mistral Medium 3.5",
    contextWindow: 128_000,
    supportsReasoning: false,
    supportsTools: true,
    supportsImages: false,
    speed: "medium",
    quality: "great",
    notes: "High-performing text/coding/agentic model.",
  },
];

/** Look up a model's metadata by id, if it's in the static catalog. */
export function getModel(id: string): NimModelInfo | undefined {
  return NIM_MODELS.find((m) => m.id === id);
}
