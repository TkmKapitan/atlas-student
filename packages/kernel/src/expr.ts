/**
 * A formula a model wrote — "a*x^2 + b", "sin(k x)", "2^x" — made into a function of its letters.
 *
 * Without eval, Function, or anything else that runs code: the text is read into a small tree of
 * numbers, letters, the four operations, powers and a fixed list of functions, and anything else
 * — an unknown name, a stray symbol, a formula too long or too deep — is refused, so a lesson whose
 * graph cannot be drawn simply has no graph. Shared by the desk, the phone and the core (which
 * checks a lesson's formulas before keeping it).
 */

export type Compiled = (vars: Readonly<Record<string, number>>) => number;

const FUNCS: Readonly<Record<string, (x: number) => number>> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  arcsin: Math.asin,
  arccos: Math.acos,
  arctan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log10,
  log2: Math.log2,
  sqrt: Math.sqrt,
  abs: Math.abs,
  floor: Math.floor,
  ceil: Math.ceil,
  sign: Math.sign,
};
const CONSTS: Readonly<Record<string, number>> = { pi: Math.PI, e: Math.E };

// Own properties only: "toString" or "constructor" must not find something on Object.prototype.
const funcOf = (name: string): ((x: number) => number) | undefined => (Object.hasOwn(FUNCS, name) ? FUNCS[name] : undefined);
const constOf = (name: string): number | undefined => (Object.hasOwn(CONSTS, name) ? CONSTS[name] : undefined);

const MAX_LENGTH = 200;
const MAX_TOKENS = 120;
const MAX_DEPTH = 30;

type Token = { kind: 'num'; value: number } | { kind: 'name'; value: string } | { kind: 'op'; value: string };

function tokenize(src: string): Token[] | null {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t') {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j += 1;
      const value = Number(src.slice(i, j));
      if (!Number.isFinite(value)) return null;
      out.push({ kind: 'num', value });
      i = j;
    } else if (/[A-Za-z]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9]/.test(src[j]!)) j += 1;
      out.push({ kind: 'name', value: src.slice(i, j) });
      i = j;
    } else if (c === '*' && src[i + 1] === '*') {
      out.push({ kind: 'op', value: '^' });
      i += 2;
    } else if ('+-*/^()·×−'.includes(c)) {
      out.push({ kind: 'op', value: c === '·' || c === '×' ? '*' : c === '−' ? '-' : c });
      i += 1;
    } else {
      return null;
    }
    if (out.length > MAX_TOKENS) return null;
  }
  return out;
}

/**
 * The formula as a function of `names` (and of the constants pi and e), or null when it is not one
 * this can read. A name made of several known letters with nothing between them ("kx") is read as
 * their product, the way the formula would be written by hand.
 */
export function compileExpr(src: string, names: readonly string[]): Compiled | null {
  if (src.length === 0 || src.length > MAX_LENGTH) return null;
  const tokens = tokenize(src);
  if (!tokens || tokens.length === 0) return null;
  const known = new Set(names);
  let at = 0;
  let depth = 0;
  const peek = (): Token | undefined => tokens[at];
  const isOp = (v: string): boolean => peek()?.kind === 'op' && peek()?.value === v;

  const fail = (): never => {
    throw new Error('unreadable');
  };

  const nameValue = (name: string): Compiled => {
    if (known.has(name)) return (v) => (Object.hasOwn(v, name) ? (v[name] ?? NaN) : NaN);
    const c = constOf(name);
    if (c !== undefined) return () => c;
    // "kx", "ab": a product of known single letters.
    if (name.length > 1 && [...name].every((ch) => known.has(ch) || constOf(ch) !== undefined)) {
      const parts = [...name].map((ch) => nameValue(ch));
      return (v) => parts.reduce((p, f) => p * f(v), 1);
    }
    return fail();
  };

  const primary = (): Compiled => {
    const t = peek();
    if (!t) return fail();
    if (t.kind === 'num') {
      at += 1;
      return () => t.value;
    }
    if (t.kind === 'op' && t.value === '(') {
      at += 1;
      const inner = expr();
      if (!isOp(')')) return fail();
      at += 1;
      return inner;
    }
    if (t.kind === 'name') {
      at += 1;
      const fn = funcOf(t.value.toLowerCase());
      if (fn) {
        // sin(x), or sin x for a single factor.
        const arg = isOp('(') ? primary() : power();
        return (v) => fn(arg(v));
      }
      return nameValue(t.value);
    }
    return fail();
  };

  const power = (): Compiled => {
    if (++depth > MAX_DEPTH) fail();
    const base = primary();
    let out = base;
    if (isOp('^')) {
      at += 1;
      const exponent = unary();
      out = (v) => Math.pow(base(v), exponent(v));
    }
    depth -= 1;
    return out;
  };

  const unary = (): Compiled => {
    if (++depth > MAX_DEPTH) fail();
    let out: Compiled;
    if (isOp('-')) {
      at += 1;
      const inner = unary();
      out = (v) => -inner(v);
    } else if (isOp('+')) {
      at += 1;
      out = unary();
    } else {
      out = power();
    }
    depth -= 1;
    return out;
  };

  const term = (): Compiled => {
    let left = unary();
    for (;;) {
      const t = peek();
      if (t?.kind === 'op' && (t.value === '*' || t.value === '/')) {
        at += 1;
        const right = unary();
        const l = left;
        left = t.value === '*' ? (v) => l(v) * right(v) : (v) => l(v) / right(v);
      } else if (t && (t.kind === 'num' || t.kind === 'name' || (t.kind === 'op' && t.value === '('))) {
        // Written side by side: 2x, 3(x+1), x sin x.
        const right = unary();
        const l = left;
        left = (v) => l(v) * right(v);
      } else {
        return left;
      }
    }
  };

  const expr = (): Compiled => {
    if (++depth > MAX_DEPTH) fail();
    let left = term();
    while (isOp('+') || isOp('-')) {
      const op = peek()!.value;
      at += 1;
      const right = term();
      const l = left;
      left = op === '+' ? (v) => l(v) + right(v) : (v) => l(v) - right(v);
    }
    depth -= 1;
    return left;
  };

  try {
    const fn = expr();
    return at === tokens.length ? fn : null;
  } catch {
    return null;
  }
}
