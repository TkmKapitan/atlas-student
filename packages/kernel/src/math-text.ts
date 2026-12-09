/**
 * Mathematics inside a line of text, as a tree a screen can draw.
 *
 * Questions, hints and solutions are written by models, and models write mathematics two ways:
 * LaTeX between dollar signs (`$\frac{1}{2}$`, `$e^{2x}$`), and the half-plain notation of a
 * calculator (`e^{2x}`, `x^2`, `a_n`, `x >= 2`). Shown as typed, both read as noise — the student
 * asked, fairly, whether this thing cannot just write mathematics. So both are turned into a small
 * tree here — superscripts, fractions, roots, matrices, symbols — and each screen draws the tree
 * with its own elements.
 *
 * Deliberately not a TeX engine. It covers what an exam question uses, and anything it does not
 * know it shows as written rather than guessing. And it builds data, never markup: a screen
 * renders the nodes one element at a time, so text from a model can only ever display the
 * characters it contains — the same rule the notes renderer keeps.
 *
 * Three habits of the input it has to survive:
 * - **Eaten backslashes.** A model that writes `"\frac"` inside JSON has written a form feed and
 *   "rac"; `\times` arrives as a tab and "imes". Those are put back before anything else.
 * - **Plain text that only looks like notation.** `2_notes.pdf` has an underscore and is
 *   not a subscript; outside dollar signs a script is taken only in the shapes notation uses.
 * - **Lost backslashes.** Some models drop them inside JSON (`frac{pi}{8}`, `k in mathbb{Z}`), write
 *   `@frac` instead, or double them (`\\frac`). Between dollar signs a known command is read with or
 *   without its backslash: a command that takes an argument only when the argument follows.
 * - **Anything at all.** Input is capped, nesting is capped, and every step consumes a character,
 *   so a hostile or broken string costs a bounded amount of work and comes out as text.
 */

export type MathNode =
  | { readonly kind: 'text'; readonly text: string }
  /** Mathematics that sat between dollar signs, kept together (only when asked for: `marked`). */
  | { readonly kind: 'expr'; readonly body: readonly MathNode[] }
  | { readonly kind: 'sup'; readonly body: readonly MathNode[] }
  | { readonly kind: 'sub'; readonly body: readonly MathNode[] }
  | { readonly kind: 'frac'; readonly num: readonly MathNode[]; readonly den: readonly MathNode[] }
  | { readonly kind: 'sqrt'; readonly body: readonly MathNode[]; readonly index: readonly MathNode[] | null }
  | { readonly kind: 'over'; readonly mark: OverMark; readonly body: readonly MathNode[] }
  | {
      readonly kind: 'matrix';
      readonly delim: Delimiter;
      /** Cases: a brace on the left and nothing on the right. */
      readonly openOnly: boolean;
      /** Rows of cells; a cell is a sequence of nodes. */
      readonly rows: readonly (readonly (readonly MathNode[])[])[];
      /** Cases and aligned lines read left to right; a matrix is centred. */
      readonly align: 'center' | 'left';
    };

export type OverMark = 'bar' | 'vec' | 'hat' | 'tilde' | 'dot';
export type Delimiter = 'paren' | 'bracket' | 'brace' | 'bar' | 'dbar' | 'none';

/** Longer than any question; beyond it the rest is shown as it is. */
const MAX_INPUT = 20_000;
/** Deeper than any real formula nests. */
const MAX_DEPTH = 24;

// --- symbols ----------------------------------------------------------------------------------

const SYMBOLS: Readonly<Record<string, string>> = {
  // Greek
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π',
  varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ',
  varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ',
  Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  // relations
  le: '≤', leq: '≤', leqslant: '≤', ge: '≥', geq: '≥', geqslant: '≥', ne: '≠', neq: '≠', approx: '≈',
  equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝', ll: '≪', gg: '≫', perp: '⊥',
  parallel: '∥', mid: '∣', nmid: '∤', models: '⊨', prec: '≺', succ: '≻', asymp: '≍',
  // arrows
  to: '→', rightarrow: '→', leftarrow: '←', gets: '←', Rightarrow: '⇒', Leftarrow: '⇐',
  Leftrightarrow: '⇔', leftrightarrow: '↔', iff: '⟺', implies: '⟹', impliedby: '⟸',
  mapsto: '↦', longrightarrow: '⟶', longleftarrow: '⟵', Longrightarrow: '⟹', Longleftarrow: '⟸',
  longmapsto: '⟼', uparrow: '↑', downarrow: '↓', hookrightarrow: '↪', rightleftharpoons: '⇌',
  nearrow: '↗', searrow: '↘',
  // sets and logic
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', subsetneq: '⊊', supset: '⊃',
  supseteq: '⊇', cup: '∪', cap: '∩', bigcup: '⋃', bigcap: '⋂', setminus: '∖', emptyset: '∅',
  varnothing: '∅', forall: '∀', exists: '∃', nexists: '∄', neg: '¬', lnot: '¬', land: '∧',
  wedge: '∧', lor: '∨', vee: '∨', therefore: '∴', because: '∵', complement: '∁',
  // operators
  times: '×', div: '÷', pm: '±', mp: '∓', cdot: '·', circ: '∘', ast: '∗', star: '⋆',
  oplus: '⊕', otimes: '⊗', bullet: '•', cdots: '⋯', ldots: '…', dots: '…', dotsc: '…', dotsb: '⋯',
  vdots: '⋮', ddots: '⋱', prime: '′', nabla: '∇', partial: '∂', infty: '∞', sum: '∑', prod: '∏',
  coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮', angle: '∠', triangle: '△',
  degree: '°', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ', top: '⊤', bot: '⊥',
  wp: '℘', square: '□', blacksquare: '■', Box: '□', checkmark: '✓', dagger: '†',
  // delimiters, as characters
  langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrace: '{',
  rbrace: '}', lvert: '|', rvert: '|', vert: '|', Vert: '‖', lVert: '‖', rVert: '‖', backslash: '\\',
  colon: ':', lbrack: '[', rbrack: ']',
};

/** Named the way they are printed: upright, as words. */
const FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'arccot', 'arcsec', 'arccsc',
  'sinh', 'cosh', 'tanh', 'coth', 'sech', 'csch', 'ln', 'log', 'lg', 'exp', 'lim', 'limsup', 'liminf',
  'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'lcm', 'arg', 'Pr', 'tr', 'rank',
  'span', 'Span', 'sgn', 'proj', 'Var', 'Cov', 'id', 'Im', 'Re',
]);

/** Commands that change how letters look; the letters are kept, in the plain face. */
const FACES = new Set([
  'text', 'textrm', 'textit', 'textbf', 'textsf', 'texttt', 'mathrm', 'mathit', 'mathbf', 'mathsf',
  'mathtt', 'boldsymbol', 'bm', 'mbox', 'operatorname', 'mathcal', 'mathscr', 'mathfrak', 'emph',
]);

/** Commands that only size or space a delimiter: dropped, the delimiter kept. */
const SIZERS = new Set([
  'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr',
  'Biggl', 'Biggr', 'middle', 'displaystyle', 'textstyle', 'scriptstyle', 'limits', 'nolimits',
]);

const SPACES: Readonly<Record<string, string>> = {
  ',': ' ', ':': ' ', ';': ' ', ' ': ' ', '!': '', quad: ' ', qquad: '  ',
  enspace: ' ', thinspace: ' ',
};

const ESCAPED: Readonly<Record<string, string>> = {
  '{': '{', '}': '}', '%': '%', '$': '$', '&': '&', '#': '#', '_': '_', '|': '‖',
};

const OVER: Readonly<Record<string, OverMark>> = {
  bar: 'bar', overline: 'bar', vec: 'vec', overrightarrow: 'vec', hat: 'hat', widehat: 'hat',
  tilde: 'tilde', widetilde: 'tilde', dot: 'dot',
};

const MATRICES: Readonly<Record<string, Delimiter>> = {
  matrix: 'none', smallmatrix: 'none', pmatrix: 'paren', bmatrix: 'bracket', Bmatrix: 'brace',
  vmatrix: 'bar', Vmatrix: 'dbar', array: 'none',
};
const LINES = new Set(['cases', 'aligned', 'align', 'align*', 'gathered', 'gather', 'gather*', 'split', 'alignat', 'eqnarray']);

/** Commands that read only with their argument after them, so the words "bar" and "dot" stay words. */
const WITH_ARGUMENT = new Set([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'sqrt', 'binom', 'dbinom', 'tbinom', 'mathbb', 'Bbb', 'begin', 'end', 'pmod',
  'overline', 'bar', 'vec', 'overrightarrow', 'hat', 'widehat', 'tilde', 'widetilde', 'dot', ...FACES,
]);
/** Symbol names too likely to be a word or a product of variables to be read without a backslash. */
const NOT_BARE = new Set(['gets', 'square', 'Box', 'top', 'bot', 'wp', 'colon', 'star', 'ast', 'vert', 'Vert', 'Re', 'Im']);

// Own properties only: a model's "\constructor" must not find Object.prototype.constructor and
// build a node whose mark or text is a function.
function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Whether a run of letters with no backslash is still a command: `frac{`, `infty`, `le`. */
function bareCommand(run: string, next: string): boolean {
  if (run.length < 2) return false;
  if (WITH_ARGUMENT.has(run)) return next === '{' || (run === 'sqrt' && next === '[');
  if (SIZERS.has(run)) return run === 'left' || run === 'right' ? /^[([|.\\{}⟨]$/.test(next) : false;
  if (own(SYMBOLS, run) !== undefined) return !NOT_BARE.has(run);
  return run === 'quad' || run === 'qquad';
}

/** 𝔸 to ℤ — the seven letters that had a character before the block was made keep it. */
const DOUBLE_STRUCK: Readonly<Record<string, string>> = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };
function doubleStruck(ch: string): string {
  if (DOUBLE_STRUCK[ch]) return DOUBLE_STRUCK[ch]!;
  if (ch >= 'A' && ch <= 'Z') return String.fromCodePoint(0x1d538 + ch.charCodeAt(0) - 65);
  if (ch >= 'a' && ch <= 'z') return String.fromCodePoint(0x1d552 + ch.charCodeAt(0) - 97);
  if (ch >= '0' && ch <= '9') return String.fromCodePoint(0x1d7d8 + ch.charCodeAt(0) - 48);
  return ch;
}

// --- repair -----------------------------------------------------------------------------------

/**
 * Backslashes a JSON parser took for escapes. `\f` `\t` `\b` `\r` `\v` became control characters;
 * `\n` became a line break, and is put back only before words no sentence starts a line with.
 */
const EATEN: readonly [RegExp, string][] = [
  [/\f(?=rac|orall|lat)/g, '\\f'],
  [/\t(?=imes|heta|ext|an\b|anh|o\b|au\b|ilde|frac|riangle|op\b|extbf|extit|herefore)/g, '\\t'],
  [/\x08(?=eta|egin|ar\b|inom|ullet|oxed|igcup|igcap|ig\b|ot\b|ackslash|ecause|mod)/g, '\\b'],
  [/\r(?=ight|ho\b|angle|ceil|floor|Rightarrow)/g, '\\r'],
  [/\v(?=ec\b|arepsilon|arphi|ert|dots|matrix|ee\b|arnothing)/g, '\\v'],
  [/\n(?=eq\b|abla|otin|exists|ewline)/g, '\\n'],
];

export function repairEscapes(text: string): string {
  let out = text;
  for (const [pattern, replacement] of EATEN) out = out.replace(pattern, replacement);
  return out;
}

// --- parsing ----------------------------------------------------------------------------------

type Mode = 'math' | 'text';

class Cursor {
  i = 0;
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  get done(): boolean {
    return this.i >= this.s.length;
  }
  peek(offset = 0): string {
    return this.s[this.i + offset] ?? '';
  }
  startsWith(token: string): boolean {
    return this.s.startsWith(token, this.i);
  }
}

const isLetter = (ch: string): boolean => /^[A-Za-z]$/.test(ch);
const isWordChar = (ch: string): boolean => /^[\p{L}\p{N}]$/u.test(ch);

/** Plain-text notation for relations: `>=` is ≥ whether or not it sat between dollar signs. */
const PLAIN: readonly [string, string][] = [
  ['<=>', '⇔'], ['>=', '≥'], ['<=', '≤'], ['!=', '≠'], ['->', '→'], ['=>', '⇒'],
];

function push(out: MathNode[], node: MathNode): void {
  const last = out[out.length - 1];
  if (node.kind === 'text') {
    if (node.text.length === 0) return;
    if (last?.kind === 'text') {
      out[out.length - 1] = { kind: 'text', text: last.text + node.text };
      return;
    }
  }
  out.push(node);
}

function pushAll(out: MathNode[], nodes: readonly MathNode[]): void {
  for (const node of nodes) push(out, node);
}

/** Text of a run of nodes, for the few places that need a plain string (an environment's name). */
function plain(nodes: readonly MathNode[]): string {
  return nodes.map((n) => (n.kind === 'text' ? n.text : '')).join('');
}

interface Stop {
  /** `}` closes a group. */
  readonly brace?: boolean;
  /** `&` and `\\` separate cells; `\end` closes the environment. */
  readonly cells?: boolean;
  /** `]` closes a root's index. */
  readonly bracket?: boolean;
}

function atStop(c: Cursor, stop: Stop): boolean {
  const ch = c.peek();
  if (stop.brace && ch === '}') return true;
  if (stop.bracket && ch === ']') return true;
  if (stop.cells && (ch === '&' || c.startsWith('\\\\') || c.startsWith('\\end'))) return true;
  return false;
}

function parseSeq(c: Cursor, mode: Mode, stop: Stop, depth: number): MathNode[] {
  const out: MathNode[] = [];
  while (!c.done && !atStop(c, stop)) {
    const before = c.i;
    parseOne(c, mode, out, stop, depth);
    if (c.i === before) {
      // Never stand still: whatever could not be read is shown as it is.
      push(out, { kind: 'text', text: c.peek() });
      c.i += 1;
    }
  }
  return out;
}

function parseOne(c: Cursor, mode: Mode, out: MathNode[], stop: Stop, depth: number): void {
  const ch = c.peek();

  if (depth > MAX_DEPTH) {
    push(out, { kind: 'text', text: ch });
    c.i += 1;
    return;
  }

  if (ch === '\\') {
    parseCommand(c, mode, out, stop, depth);
    return;
  }

  if (ch === '^' || ch === '_') {
    const script = scriptAt(c, mode, out, depth);
    if (script) {
      push(out, script);
      return;
    }
    push(out, { kind: 'text', text: ch });
    c.i += 1;
    return;
  }

  if (mode === 'math' && ch === '{') {
    // `{dy}{dx}` — two groups side by side with no command before them — is a \frac whose
    // name was lost on the way (a model's JSON ate "\f"). Read as anything else it shows dy/dx as
    // "dydx", and −x/y as "−xy": a different equation, which a student then solves correctly and is
    // marked wrong for.
    const close = matching(c.s, c.i, '{', '}');
    if (close !== -1 && c.s[close + 1] === '{' && !/[A-Za-z^_\\]/.test(c.s[c.i - 1] ?? '')) {
      const second = matching(c.s, close + 1, '{', '}');
      if (second !== -1) {
        const num = parseMathText(`$${c.s.slice(c.i + 1, close)}$`);
        const den = parseMathText(`$${c.s.slice(close + 2, second)}$`);
        push(out, { kind: 'frac', num, den });
        c.i = second + 1;
        return;
      }
    }
    c.i += 1;
    pushAll(out, parseSeq(c, mode, { brace: true }, depth + 1));
    if (c.peek() === '}') c.i += 1;
    return;
  }

  if (mode === 'math' && ch === '~') {
    push(out, { kind: 'text', text: ' ' });
    c.i += 1;
    return;
  }

  for (const [from, to] of PLAIN) {
    if (c.startsWith(from)) {
      push(out, { kind: 'text', text: to });
      c.i += from.length;
      return;
    }
  }

  // A command whose backslash was lost: `frac{1}{2}`, `x le 2`, `k in mathbb{Z}`.
  if (mode === 'math' && isLetter(ch) && !isLetter(c.s[c.i - 1] ?? '')) {
    const run = /^[A-Za-z]+/.exec(c.s.slice(c.i, c.i + 32))?.[0] ?? '';
    if (bareCommand(run, c.s[c.i + run.length] ?? '')) {
      parseCommand(c, mode, out, stop, depth, false, true);
      return;
    }
  }

  // "sqrt(x + 1)", the calculator's way.
  if (c.startsWith('sqrt(') && !isWordChar(c.s[c.i - 1] ?? '')) {
    push(out, { kind: 'text', text: '√(' });
    c.i += 5;
    return;
  }

  push(out, { kind: 'text', text: ch });
  c.i += 1;
}

/**
 * A superscript or a subscript at the cursor, or null when the character is only itself.
 *
 * Between dollar signs, TeX's rule: the next character, command or group. Outside them only the
 * shapes notation actually takes — after a letter, digit or bracket: a group, a parenthesis, a
 * number, or a letter (two at most, as in `e^ix`) that is not the start of a word.
 */
function scriptAt(c: Cursor, mode: Mode, out: MathNode[], depth: number): MathNode | null {
  const kind = c.peek() === '^' ? 'sup' : 'sub';
  const start = c.i;
  const next = c.peek(1);

  if (mode === 'text') {
    const last = out[out.length - 1];
    const prev = last === undefined ? '' : last.kind === 'text' ? last.text.slice(-1) : ')';
    // A power follows anything a power can follow; an index follows a letter — "MATH201_mid" is a file.
    const allowed = kind === 'sup' ? /[\p{L}\p{N})\]}′'|]/u : /[A-Za-z\p{Script=Greek})\]}]/u;
    if (!allowed.test(prev)) return null;
  }

  c.i += 1;
  if (next === '{') {
    c.i += 1;
    const body = parseSeq(c, 'math', { brace: true }, depth + 1);
    if (c.peek() === '}') c.i += 1;
    return { kind, body };
  }

  if (mode === 'math') {
    if (next === '\\') {
      const body: MathNode[] = [];
      parseCommand(c, mode, body, {}, depth + 1, true);
      return { kind, body };
    }
    if (next === '' || next === '}' || next === '&') {
      c.i = start;
      return null;
    }
    c.i += 1;
    return { kind, body: [{ kind: 'text', text: next === '*' ? '∗' : next }] };
  }

  // Outside dollar signs.
  const rest = c.s.slice(c.i, c.i + 40);
  if (next === '(' && kind === 'sup') {
    const close = matching(c.s, c.i, '(', ')');
    if (close !== -1 && close - c.i <= 40) {
      const inner = new Cursor(c.s.slice(c.i + 1, close));
      const body = parseSeq(inner, 'text', {}, depth + 1);
      c.i = close + 1;
      return { kind, body };
    }
  }
  // An index is a digit or two ("x_1", "a_12"), never a year ("mid_2030").
  const number = (kind === 'sup' ? /^[-−]?\d+(?:[.,]\d+)?(?![A-Za-z])/ : /^\d{1,2}(?![\d.A-Za-z])/).exec(rest);
  if (number) {
    c.i += number[0].length;
    return { kind, body: [{ kind: 'text', text: number[0].replace('-', '−') }] };
  }
  const letters = (kind === 'sup' ? /^[A-Za-z]{1,2}(?![A-Za-z0-9])/ : /^[A-Za-z](?![A-Za-z0-9])/).exec(rest);
  if (letters) {
    c.i += letters[0].length;
    return { kind, body: [{ kind: 'text', text: letters[0] }] };
  }
  if (next === '*' || next === '+' || next === '−' || (next === '-' && kind === 'sup')) {
    c.i += 1;
    return { kind, body: [{ kind: 'text', text: next === '*' ? '∗' : next === '-' ? '−' : next }] };
  }
  c.i = start;
  return null;
}

/** Index of the bracket that closes the one at `from`, or -1. */
function matching(s: string, from: number, open: string, close: string): number {
  let level = 0;
  for (let i = from; i < s.length && i < from + 400; i++) {
    if (s[i] === open) level++;
    else if (s[i] === close && --level === 0) return i;
  }
  return -1;
}

/** One required argument: a group, or in math mode a single character or command. */
function argument(c: Cursor, mode: Mode, depth: number): MathNode[] {
  while (c.peek() === ' ') c.i += 1;
  if (c.peek() === '{') {
    c.i += 1;
    const body = parseSeq(c, mode === 'text' ? 'math' : mode, { brace: true }, depth + 1);
    if (c.peek() === '}') c.i += 1;
    return body;
  }
  if (c.peek() === '\\') {
    const body: MathNode[] = [];
    parseCommand(c, 'math', body, {}, depth + 1, true);
    return body;
  }
  if (c.done) return [];
  const ch = c.peek();
  c.i += 1;
  return [{ kind: 'text', text: ch }];
}

/** A group's raw text — a `\text{…}` is words, and an environment's name is a name. */
function rawGroup(c: Cursor): string | null {
  while (c.peek() === ' ') c.i += 1;
  if (c.peek() !== '{') return null;
  const close = matching(c.s, c.i, '{', '}');
  if (close === -1) return null;
  const inside = c.s.slice(c.i + 1, close);
  c.i = close + 1;
  return inside;
}

function parseCommand(c: Cursor, mode: Mode, out: MathNode[], stop: Stop, depth: number, single = false, bare = false): void {
  const start = c.i;
  if (!bare) c.i += 1; // the backslash
  const first = c.peek();

  if (first === '\\') {
    // `\\frac`: a backslash written twice once too often. Outside a matrix's cells, a doubled
    // backslash before a known command is that command.
    const run = /^[A-Za-z]+/.exec(c.s.slice(c.i + 1, c.i + 33))?.[0] ?? '';
    if (!stop.cells && run.length > 1 && bareCommand(run, c.s[c.i + 1 + run.length] ?? '')) {
      parseCommand(c, mode, out, stop, depth, single);
      return;
    }
    // `\\` — a line break outside a matrix.
    c.i += 1;
    push(out, { kind: 'text', text: '\n' });
    return;
  }

  if (!isLetter(first)) {
    if (first === '' ) {
      push(out, { kind: 'text', text: '\\' });
      return;
    }
    c.i += 1;
    if (first in SPACES) push(out, { kind: 'text', text: SPACES[first]! });
    else if (first in ESCAPED) push(out, { kind: 'text', text: ESCAPED[first]! });
    else if (first === '(' || first === ')' || first === '[' || first === ']') {
      // A stray math delimiter outside the place it was meant to pair: dropped.
    } else push(out, { kind: 'text', text: first });
    return;
  }

  let name = '';
  while (isLetter(c.peek())) {
    name += c.peek();
    c.i += 1;
  }
  if (c.peek() === '*' && (name === 'operatorname')) c.i += 1;

  if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
    const num = argument(c, mode, depth);
    const den = argument(c, mode, depth);
    push(out, { kind: 'frac', num, den });
    return;
  }

  if (name === 'binom' || name === 'dbinom' || name === 'tbinom') {
    const top = argument(c, mode, depth);
    const bottom = argument(c, mode, depth);
    push(out, { kind: 'matrix', delim: 'paren', openOnly: false, rows: [[top], [bottom]], align: 'center' });
    return;
  }

  if (name === 'sqrt') {
    let index: MathNode[] | null = null;
    while (c.peek() === ' ') c.i += 1;
    if (c.peek() === '[') {
      c.i += 1;
      index = parseSeq(c, 'math', { bracket: true }, depth + 1);
      if (c.peek() === ']') c.i += 1;
    }
    push(out, { kind: 'sqrt', body: argument(c, mode, depth), index });
    return;
  }

  const mark = own(OVER, name);
  if (mark !== undefined) {
    push(out, { kind: 'over', mark, body: argument(c, mode, depth) });
    return;
  }

  if (name === 'mathbb' || name === 'Bbb' || name === 'mathbbm') {
    const inside = rawGroup(c) ?? (isLetter(c.peek()) ? c.s[c.i++]! : '');
    push(out, { kind: 'text', text: [...inside.trim()].map(doubleStruck).join('') });
    return;
  }

  if (FACES.has(name)) {
    const inside = rawGroup(c);
    if (inside === null) return;
    // Words stay words: only commands and scripts inside are read, spaces are kept.
    pushAll(out, parseSeq(new Cursor(inside), name.startsWith('text') || name === 'mbox' || name === 'emph' ? 'text' : 'math', {}, depth + 1));
    return;
  }

  if (name === 'begin') {
    parseEnvironment(c, out, depth);
    return;
  }
  if (name === 'end') {
    rawGroup(c);
    return;
  }

  if (SIZERS.has(name)) {
    while (c.peek() === ' ') c.i += 1;
    // `\left.` is an invisible delimiter.
    if (c.peek() === '.') c.i += 1;
    return;
  }

  if (name === 'not') {
    const negated: MathNode[] = [];
    while (c.peek() === ' ') c.i += 1;
    if (c.peek() === '\\') parseCommand(c, 'math', negated, {}, depth + 1, true);
    else if (!c.done) negated.push({ kind: 'text', text: c.s[c.i++]! });
    const symbol = plain(negated);
    const known: Record<string, string> = { '=': '≠', '∈': '∉', '⊂': '⊄', '⊆': '⊈', '∣': '∤', '≡': '≢', '∼': '≁' };
    push(out, { kind: 'text', text: own(known, symbol) ?? `${symbol}̸` });
    return;
  }

  if (name === 'pmod') {
    const inside = argument(c, mode, depth);
    push(out, { kind: 'text', text: ' (mod ' });
    pushAll(out, inside);
    push(out, { kind: 'text', text: ')' });
    return;
  }
  if (name === 'bmod' || name === 'mod') {
    push(out, { kind: 'text', text: ' mod ' });
    return;
  }
  if (name === 'newline' || name === 'cr') {
    push(out, { kind: 'text', text: '\n' });
    return;
  }

  const space = own(SPACES, name);
  if (space !== undefined) {
    push(out, { kind: 'text', text: space });
    return;
  }

  const symbol = own(SYMBOLS, name);
  if (symbol !== undefined) {
    push(out, { kind: 'text', text: symbol });
    return;
  }

  if (FUNCTIONS.has(name)) {
    // `\sin x`: the name, and the space TeX would put before its argument.
    push(out, { kind: 'text', text: name });
    if (!single && isWordChar(c.peek())) push(out, { kind: 'text', text: ' ' });
    return;
  }

  // Not known: shown as the word, not as a backslash and a guess.
  if (name.length === 0) c.i = start + 1;
  push(out, { kind: 'text', text: name });
  void stop;
}

function parseEnvironment(c: Cursor, out: MathNode[], depth: number): void {
  const env = (rawGroup(c) ?? '').trim();
  const matrix = own(MATRICES, env);
  const lines = LINES.has(env);
  if (env === 'array' || env === 'alignat') rawGroup(c); // the column spec, or the column count

  const rows: MathNode[][][] = [];
  let row: MathNode[][] = [];
  for (let guard = 0; guard < 2000 && !c.done; guard++) {
    const cell = parseSeq(c, 'math', { cells: true }, depth + 1);
    row.push(trim(cell));
    if (c.peek() === '&') {
      c.i += 1;
      continue;
    }
    if (c.startsWith('\\\\')) {
      c.i += 2;
      // An optional spacing like `\\[4pt]`.
      if (c.peek() === '[') {
        const close = c.s.indexOf(']', c.i);
        if (close !== -1 && close - c.i < 12) c.i = close + 1;
      }
      rows.push(row);
      row = [];
      continue;
    }
    // `\end{…}`
    c.i += 4;
    rawGroup(c);
    break;
  }
  if (row.some((cell) => cell.length > 0) || rows.length === 0) rows.push(row);

  if (matrix) {
    push(out, { kind: 'matrix', delim: matrix, openOnly: false, rows, align: 'center' });
  } else if (lines) {
    push(out, { kind: 'matrix', delim: env === 'cases' ? 'brace' : 'none', openOnly: env === 'cases', rows, align: 'left' });
  } else {
    // An environment with nothing to lay out (equation, displaymath …): its content, as is.
    rows.forEach((r, i) => {
      if (i > 0) push(out, { kind: 'text', text: '\n' });
      r.forEach((cell) => pushAll(out, cell));
    });
  }
}

function trim(nodes: MathNode[]): MathNode[] {
  const out = [...nodes];
  const first = out[0];
  if (first?.kind === 'text') out[0] = { kind: 'text', text: first.text.trimStart() };
  const lastIndex = out.length - 1;
  const last = out[lastIndex];
  if (last?.kind === 'text') out[lastIndex] = { kind: 'text', text: last.text.trimEnd() };
  return out.filter((n) => n.kind !== 'text' || n.text.length > 0);
}

/** Where the mathematics between `open` and `close` ends, or -1 when it is never closed. */
function closing(s: string, from: number, close: string): number {
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\' && close !== '\\)' && close !== '\\]') {
      i += 1; // an escaped character, such as `\$`
      continue;
    }
    if (s.startsWith(close, i)) return i;
    if (close === '$' && s[i] === '\n' && s[i + 1] === '\n') return -1; // a paragraph apart: not a pair
  }
  return -1;
}

function collapseSpaces(nodes: readonly MathNode[]): MathNode[] {
  const each = (list: readonly MathNode[]): MathNode[] => collapseSpaces(list);
  return nodes.map((n): MathNode => {
    switch (n.kind) {
      case 'text':
        return { kind: 'text', text: n.text.replace(/ {2,}/g, ' ') };
      case 'sup':
      case 'sub':
        return { kind: n.kind, body: each(n.body) };
      case 'frac':
        return { kind: 'frac', num: each(n.num), den: each(n.den) };
      case 'sqrt':
        return { kind: 'sqrt', body: each(n.body), index: n.index ? each(n.index) : null };
      case 'over':
        return { kind: 'over', mark: n.mark, body: each(n.body) };
      case 'expr':
        return { kind: 'expr', body: each(n.body) };
      case 'matrix':
        return { ...n, rows: n.rows.map((r) => r.map(each)) };
    }
  });
}

const OPENERS: readonly [string, string][] =[['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']];

/**
 * Whether what sits between two dollar signs is mathematics. "$x \ge 2$" is; "costs $5 and $6" is
 * money. TeX's habit is no space just inside the pair, and money is caught by it — but models
 * write "$ x^T = [-1, 0, 2] $" and "$ A $" all the time. So a pair with a space inside is still
 * mathematics when it reads as such (a lone letter, a command, a script, a relation or operator
 * sign), and never when a number follows the opening dollar straight away ("$5 and $"). A number
 * after a space ("costs $ 5 and a coffee costs $ 3") is money too, unless a real sign of
 * mathematics follows — the lone "a" of ordinary prose is not one.
 */
function dollarMath(inner: string): boolean {
  if (!/^\s|\s$/.test(inner)) return true;
  const body = inner.trim();
  if (/^\d/.test(inner) || body.length === 0) return false;
  const strong = /[\\^_={}<>×·÷±≤≥≠≈∈∉⊂⊆∪∩→⇒↔∞∑∏∫√ℝℕℤℚℂ]|\d\s*[+\-*/]\s*\d/u.test(inner);
  if (/^\d/.test(body)) return strong;
  return strong || /(?:^|[\s([,])[A-Za-z](?=$|[\s)\],.;:])/u.test(inner);
}

/**
 * A line of text with mathematics in it, as nodes. With `marked`, what sat between dollar signs
 * comes back inside an `expr` node, so a screen can set it as mathematics (italic letters, a
 * mathematical face); without it the nodes are the same as ever.
 */
export function parseMathText(input: string, options: { readonly marked?: boolean } = {}): MathNode[] {
  const text = repairEscapes(input.length > MAX_INPUT ? input.slice(0, MAX_INPUT) : input);
  const out: MathNode[] = [];
  let plainStart = 0;
  let i = 0;

  const flushPlain = (end: number): void => {
    if (end > plainStart) pushAll(out, parseSeq(new Cursor(text.slice(plainStart, end)), 'text', {}, 0));
  };

  // Where \) and \] were looked for and never found. No backslash escapes them, so a tail with
  // no closer has none for any later opener either; scanning it again for each of ten thousand
  // unclosed \( openers was quadratic.
  const deadTail = new Map<string, number>();

  while (i < text.length) {
    const opener = OPENERS.find(([open]) => text.startsWith(open, i));
    // A dollar sign before a number with no pair ("costs $5") is money, not mathematics.
    let end = -1;
    if (opener) {
      const from = i + opener[0].length;
      const dead = deadTail.get(opener[1]);
      if (dead === undefined || from < dead) {
        end = closing(text, from, opener[1]);
        if (end === -1 && (opener[1] === '\\)' || opener[1] === '\\]')) deadTail.set(opener[1], from);
      }
    }
    const inner = opener && end !== -1 ? text.slice(i + opener[0].length, end) : '';
    const paired = opener !== undefined && end !== -1 && inner.length > 0 && (opener[0] !== '$' || dollarMath(inner));
    if (opener && paired) {
      flushPlain(i);
      // TeX ignores the spaces in mathematics; "\text{if } x" is one space, not two.
      // One model writes `@frac` for `\frac`: between dollar signs an @ before a letter is a backslash.
      // The spaces just inside the pair ("$ x $") are not part of it either.
      const body = collapseSpaces(parseSeq(new Cursor(inner.trim().replace(/@(?=[A-Za-z])/g, '\\')), 'math', {}, 0));
      if (options.marked) out.push({ kind: 'expr', body });
      else pushAll(out, body);
      i = end + opener[1].length;
      plainStart = i;
      continue;
    }
    i += text[i] === '\\' ? 2 : 1;
  }
  flushPlain(text.length);
  return out;
}

const PLAIN_DELIMS: Readonly<Record<Delimiter, readonly [string, string]>> = {
  paren: ['(', ')'], bracket: ['[', ']'], brace: ['{', '}'], bar: ['|', '|'], dbar: ['‖', '‖'], none: ['[', ']'],
};

/** The nodes as plain characters — for a tooltip, a search, a test. */
export function mathToPlain(nodes: readonly MathNode[]): string {
  return nodes
    .map((n): string => {
      switch (n.kind) {
        case 'text':
          return n.text;
        case 'sup':
          return `^(${mathToPlain(n.body)})`;
        case 'sub':
          return `_(${mathToPlain(n.body)})`;
        case 'frac':
          return `(${mathToPlain(n.num)})/(${mathToPlain(n.den)})`;
        case 'sqrt':
          return `${n.index ? `root ${mathToPlain(n.index)} ` : ''}√(${mathToPlain(n.body)})`;
        case 'over':
          return `${n.mark}(${mathToPlain(n.body)})`;
        case 'expr':
          return mathToPlain(n.body);
        case 'matrix': {
          const [open, close] = PLAIN_DELIMS[n.delim];
          return `${open}${n.rows.map((r) => r.map(mathToPlain).join(', ')).join('; ')}${n.openOnly ? '' : close}`;
        }
      }
    })
    .join('');
}

/**
 * Whether a model's mathematics lost its backslashes on the way here: a control character where
 * "\frac" or "\times" was, a command written bare before its argument ("frac{x}{y}", "sqrt{2}"),
 * or two groups side by side with nothing to say what they are ("{dy}{dx}"). Text like that is
 * rejected and written again rather than stored, because a question whose equation is not the
 * one its answer key is about marks a correct student wrong.
 */
export function brokenMath(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (/[\u0008\u000b\u000c]/.test(text) || /\t(?=imes|heta|ext|o\b|frac)/.test(text)) return true;
  for (const m of text.matchAll(/\$([^$]{1,600})\$/g)) {
    const body = m[1] ?? '';
    if (/(^|[^\\A-Za-z])(frac|dfrac|sqrt|mathbb|mathrm|text|binom|vec|hat|overline)\s*\{/.test(body)) return true;
    if (/(^|[^A-Za-z^_\\}])\{[^{}]*\}\{/.test(body)) return true;
    if (/@[a-z]{2,}/.test(body)) return true;
  }
  return false;
}
