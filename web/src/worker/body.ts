import type { Refusal } from "../shared/api";

/** Reads the body of a request, and stops when it is larger than `limit`. */
export async function readBytes(request: Request, limit: number): Promise<Uint8Array | Refusal> {
  if (Number(request.headers.get("Content-Length")) > limit) return { error: "too-large" };
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.length;
    if (size > limit) return { error: "too-large" };
    parts.push(part);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}
