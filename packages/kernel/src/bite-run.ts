/**
 * How a run of bites is put together — the same on the desk and on the phone.
 *
 * Twelve bites. Every sixth asks again something from earlier in the same run, so a run is not
 * gone the moment it ends; the rest are dealt from what there is (cards due, true-or-false
 * statements, reflexes), alternating kinds so no two of a kind come three in a row when another
 * kind is there to break them. Statements are the quickest, so a run leans on them when it can.
 *
 * Pure: the screen hands in how many of each there are and a seed.
 */

export type BiteSlot =
  | { readonly kind: 'card'; readonly index: number }
  | { readonly kind: 'statement'; readonly index: number }
  | { readonly kind: 'reflex'; readonly index: number }
  /** Ask again the bite at this earlier position of the run. */
  | { readonly kind: 'recap'; readonly of: number };

export interface BiteSupply {
  readonly cards: number;
  readonly statements: number;
  readonly reflex: number;
}

export const RUN_LENGTH = 12;
export const RECAP_EVERY = 6;

/** Small seeded generator, so a run can be replayed in a test. */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export function planBiteRun(supply: BiteSupply, seed: number, length = RUN_LENGTH): BiteSlot[] {
  const random = rng(seed);
  const left = { card: Math.max(0, supply.cards), statement: Math.max(0, supply.statements), reflex: Math.max(0, supply.reflex) };
  const next = { card: 0, statement: 0, reflex: 0 };
  // How much each kind is wanted: statements most, then cards, then reflexes.
  const weight = { statement: 3, card: 2, reflex: 1.5 } as const;
  const slots: BiteSlot[] = [];

  for (let pos = 0; pos < length; pos += 1) {
    if ((pos + 1) % RECAP_EVERY === 0) {
      // A recap of something answered in this run, not the one just before it.
      const earlier = slots.map((s, i) => ({ s, i })).filter(({ s, i }) => s.kind !== 'recap' && i < pos - 1);
      const pick = earlier[Math.floor(random() * earlier.length)];
      if (pick) {
        slots.push({ kind: 'recap', of: pick.i });
        continue;
      }
    }
    const lastTwo = slots.slice(-2).map((s) => s.kind);
    const kinds = (['statement', 'card', 'reflex'] as const).filter((k) => left[k] > 0);
    if (kinds.length === 0) break;
    const fresh = kinds.filter((k) => !(lastTwo.length === 2 && lastTwo[0] === k && lastTwo[1] === k));
    const pool = fresh.length > 0 ? fresh : kinds;
    const total = pool.reduce((sum, k) => sum + weight[k], 0);
    let r = random() * total;
    let kind: (typeof pool)[number] = pool[0]!;
    for (const k of pool) {
      r -= weight[k];
      if (r <= 0) {
        kind = k;
        break;
      }
    }
    slots.push({ kind, index: next[kind] });
    next[kind] += 1;
    left[kind] -= 1;
  }
  return slots;
}

/** A reference a resent answer can be recognised by: random, URL-safe. */
export function biteRef(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
}
