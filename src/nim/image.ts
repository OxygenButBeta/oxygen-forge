import { TimeoutError, ProviderError } from "./errors.js";
import { DEFAULT_IMAGE_BASE_URL, errorForResponse, linkSignals } from "./http.js";

export interface GenerateImageParams {
  apiKey: string;
  model: string;
  prompt: string;
  width?: number;
  height?: number;
  negativePrompt?: string;
  cfgScale?: number;
  seed?: number;
  steps?: number;
  signal?: AbortSignal;
  totalTimeoutMs?: number;
  baseUrl?: string;
}

export interface ImageResult {
  /** Raw decoded image bytes. */
  bytes: Buffer;
  mime: string;
  width: number;
  height: number;
  seed?: number;
}

/**
 * Flux-style endpoints accept dimensions that are multiples of a step within a
 * bounded range. Flux on NIM allows multiples of 64 in [256, 1344].
 * Snap any requested dimension to the nearest allowed value.
 */
const FLUX_MIN = 256;
const FLUX_MAX = 1344;
const FLUX_STEP = 64;

export function snapImageDimensions(
  width: number,
  height: number,
  _model?: string,
): { width: number; height: number } {
  const snap = (v: number) => {
    const clamped = Math.min(FLUX_MAX, Math.max(FLUX_MIN, v));
    const stepped = Math.round(clamped / FLUX_STEP) * FLUX_STEP;
    return Math.min(FLUX_MAX, Math.max(FLUX_MIN, stepped));
  };
  return { width: snap(width), height: snap(height) };
}

/**
 * Generate an image and return raw bytes. Decodes base64 from
 * `artifacts[0].base64` (Flux-style response).
 */
export async function generateImage(params: GenerateImageParams): Promise<ImageResult> {
  const baseUrl = params.baseUrl ?? DEFAULT_IMAGE_BASE_URL;
  const { width, height } = snapImageDimensions(
    params.width ?? 1024,
    params.height ?? 1024,
    params.model,
  );

  const controller = new AbortController();
  const unlink = linkSignals(params.signal, controller);
  let timedOut = false;
  const totalTimer =
    params.totalTimeoutMs && params.totalTimeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, params.totalTimeoutMs)
      : undefined;

  const cleanup = () => {
    if (totalTimer) clearTimeout(totalTimer);
    unlink();
  };

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/genai/black-forest-labs/${params.model}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        prompt: params.prompt,
        width,
        height,
        ...(params.negativePrompt ? { negative_prompt: params.negativePrompt } : {}),
        ...(params.cfgScale !== undefined ? { cfg_scale: params.cfgScale } : {}),
        ...(params.seed !== undefined ? { seed: params.seed } : {}),
        ...(params.steps !== undefined ? { steps: params.steps } : {}),
      }),
      signal: controller.signal,
    });
  } catch (err) {
    cleanup();
    if (timedOut) throw new TimeoutError("total", params.totalTimeoutMs!);
    throw new ProviderError(`Network error: ${(err as Error).message}`);
  }

  if (!res.ok) {
    cleanup();
    throw await errorForResponse(res);
  }

  let json: any;
  try {
    json = await res.json();
  } catch (err) {
    cleanup();
    throw new ProviderError(`Failed to parse image response: ${(err as Error).message}`);
  }
  cleanup();

  const artifact = json?.artifacts?.[0];
  const base64: unknown = artifact?.base64 ?? json?.image ?? json?.b64_json;
  if (typeof base64 !== "string") {
    throw new ProviderError("Image response had no base64 artifact", {
      body: JSON.stringify(json).slice(0, 500),
    });
  }

  return {
    bytes: Buffer.from(base64, "base64"),
    mime: "image/png",
    width,
    height,
    seed: typeof artifact?.seed === "number" ? artifact.seed : params.seed,
  };
}
