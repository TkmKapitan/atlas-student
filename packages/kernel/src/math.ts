/** Small numeric helpers. Kept separate so the engines read as domain logic, not arithmetic. */

export const clamp = (v: number, lo = 0, hi = 1): number => (v < lo ? lo : v > hi ? hi : v);

export const mean = (xs: readonly number[]): number =>
  xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;

export function stdev(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

export function median(xs: readonly number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * clamp(t);

/** Exponential decay to a half-life. `halfLife` and `elapsed` share units. */
export const decay = (elapsed: number, halfLife: number): number =>
  elapsed <= 0 ? 1 : 0.5 ** (elapsed / halfLife);

/** Weighted mean; returns 0 when all weights are zero rather than NaN. */
export function weightedMean(pairs: readonly { value: number; weight: number }[]): number {
  const w = pairs.reduce((a, p) => a + p.weight, 0);
  return w === 0 ? 0 : pairs.reduce((a, p) => a + p.value * p.weight, 0) / w;
}

/** Keep the last `n` items of a rolling window. */
export const pushWindow = <T>(window: readonly T[], item: T, n: number): T[] =>
  [...window, item].slice(-n);

export const round = (v: number, dp = 4): number => {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
};
