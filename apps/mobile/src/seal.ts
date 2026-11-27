/**
 * The phone's half of the sealed link — what KDE Connect does with TLS, done with WebCrypto.
 *
 * After pairing nothing secret crosses the network: not the token, not the plan, not a photo.
 * The phone and the desk derive the same AES-256-GCM key from the token's hash (the desk keeps
 * the hash; the phone has the token), and every request carries a ticket sealed under it —
 * method, path, time, a fresh nonce — with its body sealed to that nonce. The desk's answer comes
 * back sealed to the same nonce and its status code, so an answer that opens is one only the
 * paired desk could have written. The desk's side is `@atlas/services` `seal.ts`; the two must
 * agree byte for byte, and the server's tests drive this same protocol from Node.
 *
 * Pairing is an ECDH exchange (P-256): the phone sends its public key and a proof that it was
 * given the code, the desk answers with its public key and a confirmation, and each side works
 * out the token for itself. The code is never sent either.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export const SEAL_HEADER = 'x-atlas-seal';
export const SEALED_TYPE = 'application/x-atlas-sealed';

/** WebCrypto exists only in a secure context — the packaged app, not the desk's page over http. */
export const canSeal = (): boolean => typeof crypto !== 'undefined' && crypto.subtle !== undefined;

// --- encodings -----------------------------------------------------------------------------

export function b64url(bytes: Uint8Array): string {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const hex = (buffer: ArrayBuffer): string => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

export async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(message)));
}

export function newNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return b64url(bytes);
}

async function hkdf(ikm: Uint8Array<ArrayBuffer>, salt: string, info: string): Promise<ArrayBuffer> {
  const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(salt), info: enc.encode(info) }, base, 256);
}

// --- the link key --------------------------------------------------------------------------

export interface LinkKeys {
  readonly keyId: string;
  readonly key: CryptoKey;
}

const keyCache = new Map<string, Promise<LinkKeys>>();

/** The key this phone shares with its desk, from the token — the same derivation as the desk's. */
export function linkKeys(token: string): Promise<LinkKeys> {
  let keys = keyCache.get(token);
  if (!keys) {
    keys = (async () => {
      const tokenHash = await sha256Hex(token);
      const bits = await hkdf(enc.encode(tokenHash), 'atlas-link-v1', 'seal');
      const key = await crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
      return { keyId: (await sha256Hex(`atlas-key-id|${tokenHash}`)).slice(0, 32), key };
    })();
    keyCache.clear();
    keyCache.set(token, keys);
  }
  return keys;
}

/** iv ‖ ciphertext ‖ tag. */
async function seal(key: CryptoKey, plain: Uint8Array<ArrayBuffer>, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, plain));
  const out = new Uint8Array(12 + body.length);
  out.set(iv, 0);
  out.set(body, 12);
  return out;
}

async function unseal(key: CryptoKey, sealed: Uint8Array<ArrayBuffer>, aad: string): Promise<Uint8Array | null> {
  if (sealed.length < 28) return null;
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: enc.encode(aad) }, key, sealed.subarray(12)),
    );
  } catch {
    return null;
  }
}

export type SealedKind = 'json' | 'bytes' | 'none';

export interface Sealed {
  readonly header: string;
  readonly nonce: string;
  readonly body: Uint8Array<ArrayBuffer> | null;
}

/** A request, sealed: the ticket for the header, and the body if there is one. */
export async function sealRequest(
  keys: LinkKeys,
  method: string,
  path: string,
  content: { json?: unknown; bytes?: Uint8Array<ArrayBuffer>; name?: string } = {},
): Promise<Sealed> {
  const nonce = newNonce();
  const kind: SealedKind = content.json !== undefined ? 'json' : content.bytes ? 'bytes' : 'none';
  const ticket = { m: method, p: path, t: Date.now(), n: nonce, c: kind, ...(content.name ? { f: content.name.slice(0, 120) } : {}) };
  const sealedTicket = await seal(keys.key, enc.encode(JSON.stringify(ticket)), `atlas-ticket|${keys.keyId}`);
  const header = `${keys.keyId}.${b64url(sealedTicket.subarray(0, 12))}.${b64url(sealedTicket.subarray(12))}`;

  const plain = kind === 'json' ? enc.encode(JSON.stringify(content.json)) : kind === 'bytes' ? content.bytes! : null;
  const body = plain === null ? null : await seal(keys.key, plain, `atlas-body|${nonce}`);
  return { header, nonce, body };
}

/** The desk's answer, opened — or null when it was not sealed by this phone's desk for this request. */
export async function openReply(keys: LinkKeys, nonce: string, status: number, sealed: Uint8Array<ArrayBuffer>): Promise<string | null> {
  const plain = await unseal(keys.key, sealed, `atlas-reply|${nonce}|${status}`);
  return plain === null ? null : dec.decode(plain);
}

// --- pairing ---------------------------------------------------------------------------------

/** The code as the desk normalises it. */
export const normaliseCode = (code: string): string => code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface PairingStart {
  readonly pub: string;
  readonly proof: string;
  /** Finishes the exchange with the desk's answer: the token, or null when the desk could not prove itself. */
  finish(deskPub: string, confirm: string): Promise<string | null>;
}

/**
 * The phone's half of pairing: a key pair made for this pairing alone, and a proof of the code.
 * The private key never leaves WebCrypto (it is not extractable).
 */
export async function startPairing(code: string): Promise<PairingStart> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pub = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const codeHash = await sha256Hex(normaliseCode(code));
  const proof = await hmacHex(codeHash, `atlas-pair|${pub}`);

  return {
    pub,
    proof,
    async finish(deskPub: string, confirm: string): Promise<string | null> {
      try {
        const desk = await crypto.subtle.importKey('raw', fromB64url(deskPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
        const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: desk }, pair.privateKey, 256));
        const token = b64url(new Uint8Array(await hkdf(shared, codeHash, 'atlas-device-token')));
        const expected = await hmacHex(token, `atlas-pair-confirm|${pub}|${deskPub}`);
        return expected === confirm ? token : null;
      } catch {
        return null;
      }
    },
  };
}
