/**
 * Reading a reply without letting it fill the phone.
 *
 * Anything on the same Wi-Fi can answer at the desk's address, and the seal is only checked
 * after the bytes are in memory — so a stranger could send a body of any size and the phone
 * would hold all of it before deciding to throw it away. The cap is enforced while reading:
 * a declared Content-Length over it is refused before a single byte is taken, and a stream
 * that grows past it is cancelled at the chunk that crossed the line.
 */

export async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = response.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) throw new Error('reply too large');

  if (response.body === null) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error('reply too large');
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('reply too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const joined = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return joined;
}
