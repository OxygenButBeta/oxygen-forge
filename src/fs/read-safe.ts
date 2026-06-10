export interface ReadSafeOptions {
  /** Cap on bytes read. Content beyond this is dropped and `truncated` is set. Default 1 MiB. */
  maxBytes?: number;
  encoding?: BufferEncoding;
}

export type ReadSafeResult =
  | { kind: "text"; content: string; truncated: boolean; bytes: number }
  | { kind: "binary"; bytes: number; reason: string };

/**
 * Decide whether a buffer is binary. Heuristic, matching what editors/grep do:
 *   - a NUL byte in the first 8 KiB → binary
 *   - or > 30% non-printable, non-whitespace bytes in the sampled prefix
 */
export function detectBinary(buf: Buffer): { binary: boolean; reason: string } {
  const sample = buf.subarray(0, 8192);
  if (sample.includes(0)) return { binary: true, reason: "contains NUL byte" };

  let suspicious = 0;
  for (const byte of sample) {
    // printable ASCII range + common whitespace (tab, lf, cr) are fine.
    const printable = byte >= 0x20 && byte <= 0x7e;
    const ws = byte === 0x09 || byte === 0x0a || byte === 0x0d;
    // bytes >= 0x80 are likely UTF-8 continuation/lead bytes — don't punish them hard.
    if (!printable && !ws && byte < 0x80) suspicious++;
  }
  const ratio = sample.length ? suspicious / sample.length : 0;
  if (ratio > 0.3) return { binary: true, reason: `${Math.round(ratio * 100)}% control bytes` };
  return { binary: false, reason: "" };
}

/**
 * Read a buffer safely: detect binary (return a marker instead of dumping bytes),
 * cap the byte count, and decode text with the requested encoding.
 */
export function readTextSafeFromBuffer(buf: Buffer, opts: ReadSafeOptions = {}): ReadSafeResult {
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const encoding = opts.encoding ?? "utf8";
  const totalBytes = buf.length;

  const det = detectBinary(buf);
  if (det.binary) {
    return { kind: "binary", bytes: totalBytes, reason: det.reason };
  }

  const truncated = totalBytes > maxBytes;
  const slice = truncated ? buf.subarray(0, maxBytes) : buf;
  return {
    kind: "text",
    content: slice.toString(encoding),
    truncated,
    bytes: totalBytes,
  };
}
