/**
 * Reading a provider's answer with a ceiling.
 *
 * A model endpoint is untrusted input: it can ignore `max_tokens` and send an arbitrarily large
 * body, and `response.json()` would read all of it before anyone could measure it. So the body
 * is read as it arrives and abandoned past the byte limit — the same approach the transit feed
 * uses in `@atlas/services/safe-fetch`. It is repeated here rather than imported because services
 * depends on this package, and the dependency only runs one way.
 */

/** Generous for any real completion (a dense OCR page is a few tens of kilobytes), small enough to read safely. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;

/**
 * A fetch() answer's body, read with a ceiling as it arrives: past `maxBytes` the stream is
 * cancelled and null is returned. `arrayBuffer()` and then a size check would already have read
 * whatever a host chose to send.
 */
export async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** A JSON body under the ceiling. Throws when the body is too large or not JSON. */
export async function readJsonCapped(response: Response, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const bytes = await readCapped(response, maxBytes);
  if (bytes === null) throw new Error('the server sent a body larger than the read ceiling');
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * The same, for an answer that must be a JSON object (or array): a reply of `null`, a number or a
 * string is refused here, so it cannot reach code that reads fields from it and throw there —
 * past the Result the caller returns, and past the fallback to the next model.
 */
export async function readJsonObjectCapped(response: Response, maxBytes = MAX_BODY_BYTES): Promise<object> {
  const value = await readJsonCapped(response, maxBytes);
  if (value === null || typeof value !== 'object') throw new Error('the server sent a reply that is not a JSON object');
  return value;
}

/** An error-detail body under the same ceiling; '' when it cannot be read. */
export async function readTextCapped(response: Response, maxBytes = MAX_BODY_BYTES): Promise<string> {
  try {
    const bytes = await readCapped(response, maxBytes);
    return bytes === null ? '' : new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}
