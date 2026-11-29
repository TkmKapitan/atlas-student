/**
 * Puzzles that keep coming: where they are found, and how a page becomes a puzzle.
 *
 * The feed offers problems in the style of Codeforces rated 800–1400 — short, each with one
 * clean idea — but only their mathematics: no programming problems. Codeforces' own pages
 * turn programs away, so the same kind of problem comes from AtCoder (Beginner and Regular
 * contests, a new set every week, each with an official English editorial), and puzzles with an
 * accepted answer from Puzzling and Mathematics Stack Exchange. Whatever the source, a puzzle is
 * kept only when its solution was found there too.
 *
 * Everything here is pure: parsing pages someone else wrote (so nothing in them is trusted — tags
 * are stripped, never rendered), turning their LaTeX into text a card can show, and placing
 * difficulty on one scale.
 */

import { dropElements, elements, mapTags, stripTags } from '@atlas/contracts';

// --- the band --------------------------------------------------------------------------------

/** The default band, on the Codeforces scale. */
export const PUZZLE_BAND = { min: 800, max: 1400 } as const;

/**
 * An AtCoder difficulty (kenkoooo's estimate, on AtCoder's rating scale) on the Codeforces scale.
 * The two scales are close at the top and apart at the bottom — AtCoder 400 (brown) is roughly
 * Codeforces 900, 800 (green) roughly 1200, 1200 (cyan) roughly 1500 — which a line through those
 * points carries well enough to choose a band.
 */
export function atcoderToCodeforces(difficulty: number): number {
  return Math.round((0.75 * difficulty + 600) / 50) * 50;
}

export const inBand = (rating: number, band: { min: number; max: number } = PUZZLE_BAND): boolean =>
  rating >= band.min && rating <= band.max;

// --- text from someone else's page -------------------------------------------------------------

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

// Own properties only: "constructor" or "toString" must not find something on Object.prototype.
const own = (table: Readonly<Record<string, string>>, key: string): string | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return own(ENTITIES, name.toLowerCase()) ?? whole;
  });
}

const GREEK: Readonly<Record<string, string>> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ',
  phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
  Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

const SYMBOLS: Readonly<Record<string, string>> = {
  leq: '≤', le: '≤', leqslant: '≤', geq: '≥', ge: '≥', geqslant: '≥', neq: '≠', ne: '≠', lt: '<', gt: '>',
  times: '×', cdot: '·', cdots: '⋯', ldots: '…', dots: '…', pm: '±', mp: '∓', infty: '∞', in: '∈', notin: '∉',
  subseteq: '⊆', subset: '⊂', supseteq: '⊇', cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅', setminus: '∖',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', implies: '⇒', Leftarrow: '⇐', iff: '⇔',
  Leftrightarrow: '⇔', forall: '∀', exists: '∃', sum: 'Σ', prod: 'Π', oplus: '⊕', otimes: '⊗', lfloor: '⌊',
  rfloor: '⌋', lceil: '⌈', rceil: '⌉', lvert: '|', rvert: '|', vert: '|', mid: '|', Vert: '‖', sim: '~',
  approx: '≈', equiv: '≡', prime: '′', circ: '∘', land: '∧', wedge: '∧', lor: '∨', vee: '∨', neg: '¬',
  lnot: '¬', ell: 'ℓ', partial: '∂', nabla: '∇', angle: '∠', triangle: '△', perp: '⊥', parallel: '∥',
  langle: '⟨', rangle: '⟩', bmod: 'mod', mod: 'mod', gcd: 'gcd', lcm: 'lcm', max: 'max', min: 'min', log: 'log',
  ln: 'ln', sin: 'sin', cos: 'cos', tan: 'tan', exp: 'exp', deg: 'deg', det: 'det', lim: 'lim',
  quad: ' ', qquad: ' ', ',': ' ', ';': ' ', '!': '', ' ': ' ', '{': '{', '}': '}', '%': '%', '$': '$', '#': '#', '&': '&', '_': '_',
};

const SUP: Readonly<Record<string, string>> = {
  0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '=': '⁼',
  '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', k: 'ᵏ', m: 'ᵐ', x: 'ˣ', a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', t: 'ᵗ', '−': '⁻',
};
const SUB: Readonly<Record<string, string>> = {
  0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '=': '₌',
  '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ',
  r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ', '−': '₋',
};

/** Longer than any formula a card shows; beyond it the rest is left as written. */
const MAX_TEX = 20_000;
/** Deeper than any real formula nests; beyond it an argument is kept as written, not recursed into. */
const MAX_DEPTH = 24;
/** How far argument() looks for a closing brace, as math-text.ts's matching() does. */
const GROUP_WINDOW = 400;

const BLACKBOARD: Readonly<Record<string, string>> = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ' };

/** The argument of a command: `{…}` with nesting, or one character. */
function argument(text: string, at: number): { value: string; end: number } | null {
  let i = at;
  while (text[i] === ' ') i++;
  if (i >= text.length) return null;
  if (text[i] !== '{') return { value: text[i]!, end: i + 1 };
  let depth = 0;
  // A bounded window: a group that never closes must not make every nesting level rescan the
  // rest of the page, which on a hostile one is quadratic work.
  for (let j = i; j < text.length && j < i + GROUP_WINDOW; j++) {
    if (text[j] === '{') depth++;
    else if (text[j] === '}' && --depth === 0) return { value: text.slice(i + 1, j), end: j + 1 };
  }
  return null;
}

function script(value: string, table: Readonly<Record<string, string>>, mark: string): string {
  const chars = [...value];
  if (chars.length > 0 && chars.every((c) => table[c] !== undefined)) return chars.map((c) => table[c]).join('');
  return chars.length === 1 ? `${mark}${value}` : `${mark}(${value})`;
}

/**
 * LaTeX as text a card can show: `2^{a} \times b^2` → `2ᵃ × b²`, `\frac{n}{2}` → `n/2`,
 * `\lfloor x \rfloor` → `⌊x⌋`. Anything it does not know loses its backslash and keeps its name.
 */
export function texToText(tex: string): string {
  return texToTextAt(tex.length > MAX_TEX ? tex.slice(0, MAX_TEX) : tex, 0);
}

function texToTextAt(tex: string, depth: number): string {
  // Past the depth limit the argument is kept as written instead of recursed into, so a page
  // nested thousands of levels deep costs a bounded amount of work and stack.
  const sub = (value: string): string => (depth >= MAX_DEPTH ? value : texToTextAt(value, depth + 1));
  let out = '';
  let i = 0;
  const s = tex.replace(/\\(left|right|big|Big|bigg|Bigg)(?![a-zA-Z])/g, '');
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '\\') {
      // A bounded slice: copying the whole rest of the page at every backslash is quadratic.
      const name = /^[a-zA-Z]+/.exec(s.slice(i + 1, i + 33))?.[0] ?? s[i + 1] ?? '';
      let next = i + 1 + name.length;
      if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'binom') {
        const a = argument(s, next);
        const b = a ? argument(s, a.end) : null;
        if (a && b) {
          const top = sub(a.value);
          const bottom = sub(b.value);
          const wrap = (x: string) => (/^[\w′.]+$/u.test(x) ? x : `(${x})`);
          out += name === 'binom' ? `C(${top}, ${bottom})` : `${wrap(top)}/${wrap(bottom)}`;
          i = b.end;
          continue;
        }
      }
      if (name === 'sqrt') {
        const a = argument(s, next);
        if (a) {
          const inner = sub(a.value);
          out += /^[\w]+$/.test(inner) ? `√${inner}` : `√(${inner})`;
          i = a.end;
          continue;
        }
      }
      if (name === 'pmod') {
        const a = argument(s, next);
        if (a) {
          out += ` (mod ${sub(a.value)})`;
          i = a.end;
          continue;
        }
      }
      if (/^(text|textrm|textit|textbf|mathrm|mathbf|mathit|mathsf|mathtt|operatorname|mbox|boldsymbol|mathbb|mathcal)$/.test(name)) {
        const a = argument(s, next);
        if (a) {
          out += name === 'mathbb' ? own(BLACKBOARD, a.value) ?? a.value : sub(a.value);
          i = a.end;
          continue;
        }
      }
      if (name === 'over' || name === 'overline' || name === 'hat' || name === 'bar' || name === 'vec' || name === 'tilde') {
        // Decorations: keep what they decorate.
        i = next;
        continue;
      }
      out += own(GREEK, name) ?? own(SYMBOLS, name) ?? name;
      // A word command eats the space after it in TeX; a symbol keeps the text readable.
      if (/^[a-zA-Z]+$/.test(name) && (own(SYMBOLS, name) ?? '').length > 1) out += ' ';
      i = next;
      continue;
    }
    if (ch === '^' || ch === '_') {
      const a = argument(s, i + 1);
      if (a) {
        out += script(sub(a.value), ch === '^' ? SUP : SUB, ch);
        i = a.end;
        continue;
      }
    }
    if (ch === '{' || ch === '}') {
      i++;
      continue;
    }
    if (ch === '~') {
      out += ' ';
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out.replace(/[ \t]+/g, ' ').replace(/ ([,.;:)])/g, '$1').trim();
}

/** Every `$…$`, `$$…$$`, `\(…\)` and `\[…\]` in a text, made readable; the rest left alone. */
export function mathInText(text: string): string {
  // Literal searches (one pass each): a lazy `([\s\S]+?)` retries the rest of the page from
  // every opening that never closes.
  const between = (s: string, open: string, close: string): string => {
    const out: string[] = [];
    let at = 0;
    for (;;) {
      const start = s.indexOf(open, at);
      if (start === -1) break;
      const end = s.indexOf(close, start + open.length);
      if (end === -1) break;
      out.push(s.slice(at, start), end > start + open.length ? texToText(s.slice(start + open.length, end)) : s.slice(start, end + close.length));
      at = end + close.length;
    }
    out.push(s.slice(at));
    return out.join('');
  };
  return between(between(between(text, '$$', '$$'), '\\[', '\\]'), '\\(', '\\)').replace(/\$([^$\n]{1,400}?)\$/g, (_, m: string) => texToText(m));
}

/**
 * A page's HTML as plain text: paragraphs and list items on their own lines, `<var>` and inline
 * LaTeX made readable, code blocks dropped (the feed is mathematics, not programs).
 */
const NOISE: ReadonlySet<string> = new Set(['script', 'style', 'noscript', 'svg']);
const PRE: ReadonlySet<string> = new Set(['pre']);
const LINE_ENDS: ReadonlySet<string> = new Set(['p', 'div', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'blockquote', 'tr', 'table']);

export function htmlToText(html: string, options: { keepPre?: boolean } = {}): string {
  // One pass each (contracts' markup.ts): a page that never closes its tags cannot stall the core.
  let s = dropElements(html, NOISE, ' ');
  if (!options.keepPre) s = dropElements(s, PRE, '\n');
  s = mapTags(s, (t) => {
    if (t.name === 'pre') return '\n';
    if (t.name === 'var') return t.closing ? '\\)' : '\\(';
    if (t.closing) return LINE_ENDS.has(t.name) ? '\n' : '';
    if (t.name === 'br' || t.name === 'hr') return '\n';
    if (t.name === 'li') return '\n• ';
    return '';
  });
  s = decodeEntities(s);
  s = mathInText(s);
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// --- AtCoder -----------------------------------------------------------------------------------

export interface ContestSample {
  readonly input: string;
  readonly output: string;
}

export interface ContestTask {
  readonly title: string;
  readonly statement: string;
  readonly constraints: string;
  /** The input format, kept as laid out: it says which number in a sample is which. */
  readonly input: string;
  readonly output: string;
  readonly samples: readonly ContestSample[];
}

/** A task id the feed takes: a Beginner or Regular contest problem. */
export const ATCODER_TASK = /^(abc|arc)(\d{3})_([a-g])$/;

/** Longer than any task section or editorial; a page that big is not carrying the problem. */
const MAX_SECTION = 60_000;

/** The English statement of an AtCoder task page, by its sections. */
export function parseAtcoderTask(html: string): ContestTask | null {
  const title = /<title>([^<]{1,200})<\/title>/.exec(html)?.[1];
  const start = html.indexOf('<span class="lang-en">');
  if (!title || start < 0) return null;
  const english = html.slice(start);
  const sections = new Map<string, string>();
  let seen = 0;
  // Only as far as the last </section>: an <h3> after it can never close, and would be retried.
  const lastSection = english.lastIndexOf('</section>');
  for (const m of (lastSection === -1 ? '' : english.slice(0, lastSection + 10)).matchAll(/<h3>([^<]{1,60})<\/h3>([\s\S]*?)<\/section>/g)) {
    // A task page has a dozen sections; a page with thousands of them is not one.
    if (++seen > 40) break;
    const name = m[1]!.trim();
    if (!sections.has(name)) sections.set(name, m[2]!.slice(0, MAX_SECTION));
  }
  const statement = sections.get('Problem Statement');
  if (!statement) return null;
  const samples: ContestSample[] = [];
  for (let n = 1; n <= 6; n++) {
    const input = sections.get(`Sample Input ${n}`);
    const output = sections.get(`Sample Output ${n}`);
    if (input === undefined || output === undefined) break;
    const pre = (body: string) => decodeEntities(stripTags(elements(body, ['pre'], 1)[0] ?? '')).trim();
    samples.push({ input: pre(input), output: pre(output) });
  }
  return {
    title: decodeEntities(title).replace(/\s+/g, ' ').trim(),
    statement: htmlToText(statement),
    constraints: htmlToText(sections.get('Constraints') ?? ''),
    input: htmlToText(sections.get('Input') ?? '', { keepPre: true }),
    output: htmlToText(sections.get('Output') ?? ''),
    samples,
  };
}

/** The official English editorial of one task, from the contest's editorial list. */
export function atcoderEditorialId(listHtml: string, contest: string, taskId: string): string | null {
  const blocks = listHtml.split(/<h3[\s>]/);
  const block = blocks.find((b) => b.includes(`/contests/${contest}/tasks/${taskId}"`));
  if (!block) return null;
  for (const item of block.split(/<li[\s>]/).slice(1)) {
    const head = item.slice(0, 80);
    if (head.includes('lang-other') || !item.includes('>Official<')) continue;
    const link = new RegExp(`href="/contests/${contest}/editorial/(\\d{1,9})"[^>]*>\\s*Editorial\\s*<`).exec(item);
    if (link) return link[1]!;
  }
  return null;
}

/** The text of an editorial page, without its code. */
export function parseAtcoderEditorial(html: string): string | null {
  const head = html.indexOf('<hr class="mt-1">');
  if (head < 0) return null;
  const end = html.indexOf('<div class="clearfix">', head);
  const stop = Math.min(end < 0 ? html.length : end, head + MAX_SECTION);
  const body = htmlToText(html.slice(head, stop));
  const text = body.replace(/^(Sample code|Sample Code|Implementation)[^\n]*:?\s*$/gim, '').trim();
  return text.length >= 40 ? text : null;
}

/** AtCoder tasks in the band that have not been looked at, newest contests first. */
export function atcoderCandidates(
  models: Readonly<Record<string, { readonly difficulty?: number; readonly is_experimental?: boolean } | null | undefined>>,
  known: ReadonlySet<string>,
  band: { min: number; max: number } = PUZZLE_BAND,
): { taskId: string; contest: string; rating: number }[] {
  const out: { taskId: string; contest: string; rating: number; n: number }[] = [];
  for (const [taskId, model] of Object.entries(models)) {
    const m = ATCODER_TASK.exec(taskId);
    if (!m || known.has(taskId) || typeof model?.difficulty !== 'number' || model.is_experimental) continue;
    const rating = atcoderToCodeforces(model.difficulty);
    if (inBand(rating, band)) out.push({ taskId, contest: `${m[1]}${m[2]}`, rating, n: Number(m[2]) });
  }
  return out.sort((a, b) => b.n - a.n || a.taskId.localeCompare(b.taskId)).map(({ n: _n, ...rest }) => rest);
}

// --- checking the cases ---------------------------------------------------------------------------

const normalise = (s: string): string => s.trim().replace(/\s+/g, ' ').replace(/^"|"$/g, '').toLowerCase();

/** Whether a case's answer is one the source's examples actually give. */
export function answerInSamples(answer: string, samples: readonly ContestSample[]): boolean {
  const a = normalise(answer);
  return a.length > 0 && samples.some((s) => normalise(s.output) === a || s.output.split('\n').some((line) => normalise(line) === a));
}

/** A student's answer to a case, against the source's: exact, ignoring case and spacing. */
export function caseRight(given: string, expected: string): boolean {
  const g = normalise(given).replace(/\.$/, '');
  const e = normalise(expected);
  if (g === e) return true;
  const num = (x: string) => (/^-?\d+(\.\d+)?$/.test(x) ? Number(x) : null);
  return num(g) !== null && num(g) === num(e);
}

// --- Stack Exchange --------------------------------------------------------------------------

/** Tags that make a Puzzling question a word game or a picture, not mathematics. */
const NOT_MATHS = new Set([
  'cipher', 'rebus', 'riddle', 'word', 'wordplay', 'lateral-thinking', 'visual', 'steganography',
  'enigmatic-puzzle', 'knowledge', 'computer-puzzle', 'english', 'language', 'pattern', 'grid-deduction',
  'chess', 'video-games', 'story', 'formation-of-numbers', 'mathematical-pattern', 'cryptic-clues',
]);

export interface SeQuestion {
  readonly question_id: number;
  readonly title: string;
  readonly body?: string;
  readonly tags: readonly string[];
  readonly score: number;
  readonly accepted_answer_id?: number;
  readonly link: string;
  readonly creation_date: number;
  readonly owner?: { readonly display_name?: string };
}

/** Whether a question can be a puzzle here: an accepted answer, words only, a reasonable length. */
export function seQuestionFits(q: SeQuestion, minScore: number): boolean {
  if (!q.accepted_answer_id || q.score < minScore || typeof q.body !== 'string' || !q.body) return false;
  // The feed is someone else's JSON: a missing tags array or a date Date cannot hold would
  // throw while the candidate is built, and take the whole refresh down with it.
  if (typeof q.title !== 'string' || !Array.isArray(q.tags)) return false;
  if (!Number.isFinite(q.creation_date) || Math.abs(q.creation_date * 1000) > 8.64e15) return false;
  if (q.tags.some((t) => NOT_MATHS.has(t))) return false;
  if (/<img\s/i.test(q.body) || q.body.length > 6000) return false;
  return true;
}
