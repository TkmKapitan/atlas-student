/**
 * LaTeX that lost its backslashes on the way out of a model.
 *
 * Asked for JSON — and held to a JSON grammar, as local models are — a model writing `$\phi$`
 * faces a string where `\p` is not a legal escape. Some write it correctly doubled; many drop the
 * backslash (`$phi_1$`, `$a_n(x) neq 0$`), and some substitute a character for it (`$@sin x$`).
 * The screen then draws "phi" and "neq" as italic letters, and a card or a question reads wrong.
 *
 * This puts back what is certain: inside a `$…$` span, a known command name standing on its own
 * (not part of a longer word, not already escaped) gets its backslash; `@cmd` becomes `\cmd`.
 * Words inside `\text{…}` and word subscripts like `x_{min}` are left alone, and nothing outside
 * dollar signs is touched.
 */

const COMMANDS = [
  'frac', 'dfrac', 'tfrac', 'sqrt', 'neq', 'leq', 'geq', 'approx', 'equiv', 'sim', 'simeq', 'cong', 'propto',
  'cdot', 'cdots', 'ldots', 'vdots', 'ddots', 'dots', 'times', 'div', 'pm', 'mp', 'infty',
  'sum', 'prod', 'int', 'iint', 'oint', 'lim', 'limsup', 'liminf', 'sup', 'inf', 'max', 'min', 'det', 'ker', 'dim',
  'log', 'ln', 'exp', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'alpha', 'beta', 'gamma', 'Gamma', 'delta', 'Delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'Theta',
  'vartheta', 'iota', 'kappa', 'lambda', 'Lambda', 'mu', 'nu', 'xi', 'Xi', 'pi', 'Pi', 'rho', 'sigma', 'Sigma', 'tau',
  'upsilon', 'phi', 'Phi', 'varphi', 'chi', 'psi', 'Psi', 'omega', 'Omega',
  'partial', 'nabla', 'forall', 'exists', 'nexists', 'subset', 'subseteq', 'supset', 'supseteq', 'cup', 'cap',
  'bigcup', 'bigcap', 'setminus', 'emptyset', 'varnothing', 'in', 'notin', 'ni', 'mapsto', 'to', 'rightarrow',
  'Rightarrow', 'leftarrow', 'Leftarrow', 'leftrightarrow', 'Leftrightarrow', 'iff', 'implies',
  'mathbb', 'mathbf', 'mathrm', 'mathcal', 'operatorname', 'text', 'left', 'right', 'begin', 'end',
  'quad', 'qquad', 'overline', 'underline', 'hat', 'bar', 'vec', 'tilde', 'binom', 'prime', 'circ',
  'langle', 'rangle', 'lfloor', 'rfloor', 'lceil', 'rceil', 'neg', 'land', 'lor', 'wedge', 'vee',
  'oplus', 'otimes', 'perp', 'parallel', 'angle', 'mid', 'le', 'ge', 'ne',
];

// Longest first, so "leq" is tried before "le" and "varphi" before "phi".
const ALT = [...COMMANDS].sort((a, b) => b.length - a.length).join('|');
const BARE = new RegExp(`(^|[^A-Za-z\\\\@])(${ALT})(?![A-Za-z])`, 'g');
const AT = new RegExp(`@(${ALT})(?![A-Za-z])`, 'g');

/** A placeholder no model writes: what is kept aside while the rest is repaired. */
const HOLD = '\u0001';
const HELD = new RegExp(`${HOLD}(\\d+)${HOLD}`, 'g');

function repairMath(math: string): string {
  const kept: string[] = [];
  const hold = (text: string): string => {
    kept.push(text);
    return `${HOLD}${kept.length - 1}${HOLD}`;
  };
  // \text{…} is words, not mathematics.
  let body = math.replace(/(\\|@)?text\{[^{}]*\}/g, (m) => hold(m.startsWith('\\') ? m : `\\${m.replace(/^@/, '')}`));
  // A word as a subscript or superscript (x_{min}, a^{max}) is a label, not a command.
  body = body.replace(/[_^]\{[A-Za-z]+\}/g, (m) => hold(m));
  body = body.replace(AT, '\\$1');
  // Twice: a match consumes the character before it, so "neq phi" needs a second look.
  for (let i = 0; i < 2; i++) body = body.replace(BARE, (_m, before: string, cmd: string) => `${before}\\${cmd}`);
  return body.replace(HELD, (_m, i: string) => kept[Number(i)] ?? '');
}

/** Repair every `$…$` span of a string; everything else is left exactly as it was. */
export function repairLatex(text: string): string {
  if (!text.includes('$')) return text;
  return text.replace(/(\$\$?)([^$]+?)\1/g, (_m, fence: string, math: string) => `${fence}${repairMath(math)}${fence}`);
}

/** JSON.parse survives far deeper nesting than the call stack does; past this, leave the value as it is. */
const MAX_DEPTH = 64;

/** The same, through every string of a parsed JSON value. */
export function repairLatexDeep<T>(value: T, depth = 0): T {
  if (typeof value === 'string') return repairLatex(value) as T;
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => repairLatexDeep(v, depth + 1)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // defineProperty, not assignment: a "__proto__" key from JSON.parse must become an own
      // property, not invoke the prototype setter.
      Object.defineProperty(out, k, {
        value: repairLatexDeep(v, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out as T;
  }
  return value;
}
