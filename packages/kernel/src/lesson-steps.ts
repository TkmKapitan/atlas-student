/**
 * A lesson in steps, the way the interactive-course apps teach: ask before telling.
 *
 * A step is one screen. Most ask something — pick the right option, type a number, put the steps of
 * an argument in order, call a statement true or false — and every answer gets its own reply: a
 * wrong option says what that option gets wrong, not just "no". Between them, a few lines of
 * explanation build the idea up. The student may try again after a wrong answer; only the first
 * try counts for the stars, so trying again is free.
 *
 * Shared by the desk and the phone (which plays lessons offline), so checking an answer is here.
 *
 * Some explanations come in a form memory holds better than plain text (`look`): a **story** to
 * open on, a **picture** — a familiar thing mapped onto the idea part by part, and where the
 * comparison stops working — and a **memory** hook, a short cue tied to the meaning. An explanation
 * without a look, or a player that does not know one, shows the text as before.
 */

export type ExplainLook = 'story' | 'picture' | 'memory';

export interface AnalogyPair {
  /** The part of the familiar thing… */
  readonly familiar: string;
  /** …and what it stands for in the topic. */
  readonly idea: string;
}

export type LessonStep =
  | { readonly type: 'explain'; readonly text: string; readonly look?: ExplainLook; readonly pairs?: readonly AnalogyPair[]; readonly cue?: string }
  | { readonly type: 'choice'; readonly question: string; readonly options: readonly { readonly text: string; readonly right: boolean; readonly feedback: string }[]; readonly explain: string }
  | { readonly type: 'number'; readonly question: string; readonly answer: string; readonly hint: string; readonly explain: string }
  | { readonly type: 'order'; readonly question: string; readonly items: readonly string[]; readonly explain: string }
  | { readonly type: 'truefalse'; readonly statement: string; readonly truth: boolean; readonly explain: string }
  | {
      /**
       * A graph to change and watch, then a question read off it — the way a model you can pull
       * teaches better than a picture of one. `fn` is a formula in x and the parameters (read by
       * expr.ts, never run as code); `ref`, when given, a fixed curve to compare against.
       */
      readonly type: 'explore';
      readonly text: string;
      readonly fn: string;
      readonly ref: string | null;
      readonly params: readonly { readonly name: string; readonly min: number; readonly max: number; readonly step: number; readonly start: number }[];
      readonly x: readonly [number, number];
      readonly y: readonly [number, number];
      readonly question: string;
      readonly answer: string;
      readonly hint: string;
      readonly explain: string;
    };

export interface Lesson {
  readonly title: string;
  readonly hook: string;
  readonly steps: readonly LessonStep[];
}

export const asks = (step: LessonStep): boolean => step.type !== 'explain';

/**
 * A number as a student types it: 0.5, .5, 1/2, -3, 2e3, "x = 4" — and as other subjects write
 * one: a percentage ("95%", "%95") or a number with its unit ("1 saat", "20 V", "70 mg/dL", "5cm").
 * Null when it is not one: a range ("7-11") or a symbol ("2n") is not a number to type.
 */
export function readNumber(raw: string): number | null {
  // A number is short; a "number" of thousands of characters is not one.
  if (raw.length > 60) return null;
  const bare = raw.trim().replace(/^[a-z]\s*=\s*/i, '').replace(/^%\s*/, '').replace(/\s*%$/, '');
  const plain = plainNumber(bare);
  if (plain !== null) return plain;
  // A unit after the number: spaced ("1 saat", "20 V"), or at least two letters long ("5cm").
  const unit = /^(-?[\d.,]+(?:\/[\d.,]+)?)(\s+|(?=[\p{L}°µΩ]{2}))[\p{L}°µΩ][\p{L}°µΩ/²³·.]*$/u.exec(bare);
  return unit ? plainNumber(unit[1]!) : null;
}

function plainNumber(raw: string): number | null {
  const t = raw.replace(/,/g, '.').replace(/\s+/g, '');
  const frac = /^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/.exec(t);
  if (frac) {
    const d = Number(frac[2]);
    return d === 0 ? null : Number(frac[1]) / d;
  }
  if (!/^-?(\d+\.?\d*|\.\d+)(e-?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Whether a typed number is the step's answer, to a relative 0.5% (or 1e-6 near zero). */
export function numberRight(answer: string, typed: string): boolean {
  const want = readNumber(answer);
  const got = readNumber(typed);
  if (want === null || got === null) return answer.trim().toLowerCase() === typed.trim().toLowerCase();
  return Math.abs(want - got) <= Math.max(1e-6, Math.abs(want) * 0.005);
}

/** Whether an order is the right one (the step's items are stored in the right order). */
export function orderRight(items: readonly string[], chosen: readonly string[]): boolean {
  return items.length === chosen.length && items.every((it, i) => it === chosen[i]);
}

/** A fixed shuffle for an order step, so the same lesson shows the same puzzle — never already solved. */
export function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let s = seed >>> 0 || 7;
  for (let i = out.length - 1; i > 0; i -= 1) {
    s = (s * 1103515245 + 12345) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  if (out.length > 1 && out.every((x, i) => x === items[i])) out.push(out.shift()!);
  return out;
}

/** Stars for a finished lesson, from the questions right at the first try. */
export function starsFor(firstTry: number, asked: number): 1 | 2 | 3 {
  if (asked === 0) return 3;
  const share = firstTry / asked;
  return share >= 0.85 ? 3 : share >= 0.55 ? 2 : 1;
}
