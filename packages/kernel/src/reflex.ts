/**
 * Reflex drills: the recognitions a student should make in seconds, practised until they do.
 *
 * "What type is this differential equation?", "which rule first?", "what form is this limit?" —
 * none of these is the hard part of a problem, and every one of them costs minutes in an exam when
 * it is not automatic. So they are drilled the way exam-prep apps drill reflexes: short, timed,
 * level by level.
 *
 * Not only maths: a computing course drills reading binary and hex, two's complement, logic and
 * Big-O; circuits and engineering drill unit prefixes, Ohm's law and resistors; statistics drills
 * medians, means and z-scores; chemistry drills molar mass. A course with no drill of its own (law,
 * history, a language) practises from its own material in Games, Bites and Cards instead.
 *
 * Every item is built from its answer, never guessed at: an equation is generated *as* a
 * Bernoulli equation, from forms chosen so that it is not also separable or linear (the methods a
 * course tries first), so the answer key is right by construction. Items are generated from a seed,
 * so the phone can drill offline and the desk can check the same item later.
 */

export type ReflexSkill =
  | 'ode-type'
  | 'limit-form'
  | 'derivative-rule'
  | 'integral-method'
  | 'system-solutions'
  | 'matrix-entry'
  | 'determinant'
  | 'sequence-limit'
  | 'number-base'
  | 'boolean-value'
  | 'twos-complement'
  | 'big-o'
  | 'si-units'
  | 'ohms-law'
  | 'resistors'
  | 'center'
  | 'z-score'
  | 'molar-mass';

/** The kinds of course a skill belongs to (see `skillDomains` in services for how a course is read). */
export type SkillDomain =
  | 'differential equations'
  | 'calculus'
  | 'linear algebra'
  | 'real analysis'
  | 'computing'
  | 'circuits'
  | 'science and engineering'
  | 'statistics'
  | 'chemistry';

export interface ReflexItem {
  readonly id: string;
  readonly skill: ReflexSkill;
  readonly level: 1 | 2 | 3;
  readonly prompt: string;
  /** The thing to recognise or compute, displayed on its own line. */
  readonly expression: string;
  readonly kind: 'choice' | 'number';
  readonly options: readonly string[];
  readonly answer: string;
  readonly why: string;
  /** A fair time for this item, in milliseconds. Faster than this is a reflex. */
  readonly targetMs: number;
}

export interface SkillInfo {
  readonly skill: ReflexSkill;
  readonly label: string;
  /** The kind of course it belongs to. */
  readonly domain: SkillDomain;
  /** The syllabus week from which it makes sense (the class must have reached it). */
  readonly fromWeek: number;
}

export const SKILLS: readonly SkillInfo[] = [
  { skill: 'ode-type', label: 'Which type of ODE?', domain: 'differential equations', fromWeek: 2 },
  { skill: 'limit-form', label: 'Which limit form?', domain: 'calculus', fromWeek: 3 },
  { skill: 'derivative-rule', label: 'Which derivative rule first?', domain: 'calculus', fromWeek: 4 },
  { skill: 'integral-method', label: 'Which integration method?', domain: 'calculus', fromWeek: 11 },
  { skill: 'system-solutions', label: 'How many solutions?', domain: 'linear algebra', fromWeek: 2 },
  { skill: 'matrix-entry', label: 'An entry of a product', domain: 'linear algebra', fromWeek: 4 },
  { skill: 'determinant', label: 'Determinants', domain: 'linear algebra', fromWeek: 13 },
  { skill: 'sequence-limit', label: 'Does it converge?', domain: 'real analysis', fromWeek: 2 },
  { skill: 'number-base', label: 'Binary, hex, decimal', domain: 'computing', fromWeek: 1 },
  { skill: 'boolean-value', label: 'True or false: 1 or 0?', domain: 'computing', fromWeek: 2 },
  { skill: 'twos-complement', label: "Two's complement", domain: 'computing', fromWeek: 3 },
  { skill: 'big-o', label: 'How fast does it grow? (Big-O)', domain: 'computing', fromWeek: 4 },
  { skill: 'si-units', label: 'Unit prefixes', domain: 'science and engineering', fromWeek: 1 },
  { skill: 'ohms-law', label: "Ohm's law and power", domain: 'circuits', fromWeek: 2 },
  { skill: 'resistors', label: 'Series and parallel', domain: 'circuits', fromWeek: 3 },
  { skill: 'center', label: 'Median and mean', domain: 'statistics', fromWeek: 1 },
  { skill: 'z-score', label: 'z-scores', domain: 'statistics', fromWeek: 4 },
  { skill: 'molar-mass', label: 'Molar mass', domain: 'chemistry', fromWeek: 2 },
];

// --- randomness, from a seed -------------------------------------------------------------------

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
const shuffle = <T>(r: () => number, list: readonly T[]): T[] => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};

/** Four options: the answer and three others, in a seeded order. */
function choices(r: () => number, answer: string, pool: readonly string[]): string[] {
  const others = shuffle(r, pool.filter((o) => o !== answer)).slice(0, 3);
  return shuffle(r, [answer, ...others]);
}

const coef = (n: number, v: string, first = false): string => {
  const abs = Math.abs(n);
  const body = abs === 1 ? v : `${abs}${v}`;
  return n < 0 ? `${first ? '−' : ' − '}${body}` : `${first ? '' : ' + '}${body}`;
};

// --- differential equations --------------------------------------------------------------------

const ODE = {
  separable: 'Separable',
  linear: 'Linear (first order)',
  bernoulli: 'Bernoulli',
  exact: 'Exact',
  homogeneous: 'Homogeneous (y/x)',
  constant: 'Constant coefficients',
  euler: 'Cauchy–Euler',
} as const;

/** The week each type is taught in this course's plan; drills only use what the class has reached. */
const ODE_WEEK: Readonly<Record<keyof typeof ODE, number>> = {
  separable: 2,
  exact: 2,
  linear: 3,
  bernoulli: 3,
  homogeneous: 4,
  constant: 6,
  euler: 9,
};

function odeItem(r: () => number, level: 1 | 2 | 3, reach: number): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  const types = (Object.keys(ODE) as (keyof typeof ODE)[]).filter((t) => ODE_WEEK[t] <= reach);
  const type: keyof typeof ODE = pick(r, types.length > 0 ? types : (['separable'] as (keyof typeof ODE)[]));
  let expression = '';
  let why = '';

  switch (type) {
    case 'separable': {
      // g(y) never a plain power of y, and f(x) never x: either would make it Bernoulli or homogeneous too.
      const f = pick(r, ['x²', 'eˣ', 'cos x', '1/(1 + x²)', 'x·eˣ', '√x']);
      const g = pick(r, ['eʸ', 'sin y', 'cos y', 'e^(−y)']);
      expression = level === 1 ? `y′ = ${f}·${g}` : pick(r, [`y′ − ${f}·${g} = 0`, `(1/${g})·y′ = ${f}`]);
      why = `It is f(x)·g(y): put every y on one side and every x on the other, and integrate.`;
      break;
    }
    case 'linear': {
      const [p, q] = pick(r, [['2/x', 'x³'], ['1', 'sin x'], ['−1/x', 'x²'], ['tan x', 'cos x'], ['2', 'x'], ['1/x', 'eˣ'], ['4', 'e^(2x)']] as const);
      expression =
        level === 1
          ? `y′ + ${p === '1' ? 'y' : `(${p})·y`} = ${q}`
          : pick(r, [`y′ = ${q} − ${p === '1' ? 'y' : `(${p})·y`}`, `${p === '2/x' ? `x·y′ + 2y = x⁴` : `y′ + ${p === '1' ? 'y' : `(${p})·y`} − ${q} = 0`}`]);
      why = 'It is y′ + p(x)·y = q(x), with y to the first power: multiply by the integrating factor e^(∫p).';
      break;
    }
    case 'bernoulli': {
      const [p, q, n] = pick(r, [['1/x', 'x', '²'], ['2', 'eˣ', '³'], ['−1/x', 'x²', '²'], ['1', 'x', '⁻¹'], ['3/x', 'x⁴', '²']] as const);
      const power = n === '⁻¹' ? '/y' : `·y${n}`;
      expression =
        level === 1
          ? `y′ + (${p})·y = ${q}${power}`
          : level === 2
            ? `y′ = ${q}${power} − (${p})·y`
            : `y′ + (${p})·y = ${q}·√y`;
      why = 'It is y′ + p·y = q·yⁿ with n ≠ 0, 1: substitute v = y^(1−n) and it becomes linear.';
      break;
    }
    case 'exact': {
      const [m, n] = pick(r, [
        ['sin y + y·eˣ', 'x·cos y + eˣ'],
        ['2x·eʸ', 'x²·eʸ + 2y'],
        ['y − sin x', 'x + eʸ'],
        ['3x²·y', 'x³ + 3y²'],
        ['eˣ·sin y + 2x', 'eˣ·cos y'],
      ] as const);
      expression = level === 1 ? `(${m}) dx + (${n}) dy = 0` : `(${m}) + (${n})·y′ = 0`;
      why = 'M dx + N dy = 0 with ∂M/∂y = ∂N/∂x: find F with F_x = M, F_y = N; the solution is F = c.';
      break;
    }
    case 'homogeneous': {
      if (level === 1) {
        // (ax + by)/(cx + dy) with b ≠ −c (else exact), c, d ≠ 0 (else Bernoulli or linear), ad ≠ bc.
        let a = 1, b = 1, c = 1, d = 1;
        for (let i = 0; i < 50; i++) {
          a = pick(r, [1, 2, 3, -1]);
          b = pick(r, [1, 2, 3, -2]);
          c = pick(r, [1, 2, 3]);
          d = pick(r, [-1, -2, 2, 3]);
          if (b !== -c && a * d !== b * c) break;
        }
        expression = `y′ = (${coef(a, 'x', true)}${coef(b, 'y')})/(${coef(c, 'x', true)}${coef(d, 'y')})`;
      } else {
        expression = pick(r, ['y′ = y/x + e^(y/x)', 'y′ = y/x + tan(y/x)', 'x·y′ = y + √(x² + y²)']);
      }
      why = 'The right side depends only on y/x: substitute y = v·x and it separates.';
      break;
    }
    case 'constant': {
      const a = pick(r, [-4, -2, 1, 2, 3, 5]);
      const b = pick(r, [-3, 1, 2, 4, 6]);
      expression = level === 1 ? `y″${coef(a, 'y′')}${coef(b, 'y')} = 0` : `y″${coef(a, 'y′')}${coef(b, 'y')} = ${pick(r, ['eˣ', 'sin 2x', 'x²'])}`;
      why = 'Second order, linear, constant coefficients: solve the characteristic equation r² + ar + b = 0.';
      break;
    }
    case 'euler': {
      const a = pick(r, [-2, -1, 1, 3]);
      const b = pick(r, [-4, 1, 2, 4]);
      expression = `x²·y″${coef(a, 'x·y′')}${coef(b, 'y')} = 0`;
      why = 'The power of x matches the order of each derivative: try y = xᵐ.';
      break;
    }
  }
  const pool = (Object.keys(ODE) as (keyof typeof ODE)[]).filter((t) => ODE_WEEK[t] <= Math.max(reach, 4)).map((t) => ODE[t]);
  return { prompt: 'Which method solves it most directly?', expression, kind: 'choice', options: choices(r, ODE[type], pool), answer: ODE[type], why };
}

// --- calculus -------------------------------------------------------------------------------------

const LIMIT = { zeroZero: '0/0', infInf: '∞/∞', zeroInf: '0·∞', infMinusInf: '∞ − ∞', oneInf: '1^∞', zeroZeroPow: '0⁰', none: 'Not indeterminate' } as const;

function limitItem(r: () => number, reach: number): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  const late = reach >= 6;
  const a = int(r, 2, 7);
  const b = int(r, 1, 9);
  const cases: { form: keyof typeof LIMIT; expression: string }[] = [
    { form: 'zeroZero', expression: `lim_{x→0} sin(${a}x)/x` },
    { form: 'zeroZero', expression: `lim_{x→${a}} (x² − ${a * a})/(x − ${a})` },
    { form: 'zeroZero', expression: 'lim_{x→0} (eˣ − 1)/x' },
    { form: 'infInf', expression: `lim_{x→∞} (${a}x² + ${b})/(${b}x² − x)` },
    { form: 'infInf', expression: 'lim_{x→∞} ln x / x' },
    { form: 'none', expression: `lim_{x→${a}} (x² + ${b})/(x + ${b})` },
    { form: 'none', expression: `lim_{x→0} (cos x + ${b})/(x + 1)` },
    ...(late
      ? ([
          { form: 'zeroInf', expression: 'lim_{x→0⁺} x·ln x' },
          { form: 'zeroInf', expression: `lim_{x→∞} x·sin(${a}/x)` },
          { form: 'infMinusInf', expression: 'lim_{x→∞} (√(x² + x) − x)' },
          { form: 'infMinusInf', expression: 'lim_{x→0⁺} (1/x − 1/sin x)' },
          { form: 'oneInf', expression: `lim_{x→∞} (1 + ${a}/x)^x` },
          { form: 'zeroZeroPow', expression: 'lim_{x→0⁺} xˣ' },
        ] as const)
      : []),
  ];
  const c = pick(r, cases);
  const why: Record<keyof typeof LIMIT, string> = {
    zeroZero: 'Substituting gives 0 over 0: simplify, use a standard limit, or L’Hôpital.',
    infInf: 'Both grow without bound: divide by the highest power, or L’Hôpital.',
    zeroInf: 'A factor going to 0 times one going to ∞: rewrite as a quotient first.',
    infMinusInf: 'Two infinities subtracted: combine into one fraction, or multiply by the conjugate.',
    oneInf: 'Base → 1, exponent → ∞: take the logarithm (or use (1 + a/x)^x → eᵃ).',
    zeroZeroPow: 'Base and exponent both → 0: take the logarithm.',
    none: 'Substitute directly — nothing is indeterminate.',
  };
  const pool = Object.values(LIMIT).filter((f) => late || ['0/0', '∞/∞', 'Not indeterminate'].includes(f));
  return { prompt: 'What does direct substitution give?', expression: c.expression, kind: 'choice', options: choices(r, LIMIT[c.form], pool.length >= 4 ? pool : [...pool, '0·∞']), answer: LIMIT[c.form], why: why[c.form] };
}

const RULE = { chain: 'Chain rule', product: 'Product rule', quotient: 'Quotient rule', basic: 'Power and sum rules only' } as const;

function derivativeItem(r: () => number, level: 1 | 2 | 3): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  const a = int(r, 2, 6);
  const cases: { rule: keyof typeof RULE; f: string }[] =
    level === 1
      ? [
          { rule: 'chain', f: `sin(x${'³'})` },
          { rule: 'chain', f: `e^(x² + ${a})` },
          { rule: 'chain', f: `(${a}x + 1)⁵` },
          { rule: 'chain', f: `ln(x² + ${a})` },
          { rule: 'product', f: 'x²·eˣ' },
          { rule: 'product', f: 'x³·sin x' },
          { rule: 'product', f: 'x·ln x' },
          { rule: 'quotient', f: 'sin x/(x² + 1)' },
          { rule: 'quotient', f: `(x + ${a})/(x − 1)` },
          { rule: 'basic', f: `${a}x⁴ − 2x + 7` },
          { rule: 'basic', f: `5/x² + √x` },
        ]
      : [
          { rule: 'product', f: `x²·sin(${a}x)` },
          { rule: 'chain', f: 'sin(x²·eˣ)' },
          { rule: 'quotient', f: 'x·eˣ/(x + 1)' },
          { rule: 'chain', f: 'e^(sin x)' },
          { rule: 'product', f: 'eˣ·cos(x²)' },
          { rule: 'chain', f: '√(x/(x + 1))' },
          { rule: 'quotient', f: 'ln x/(x² + 1)' },
        ];
  const c = pick(r, cases);
  const why: Record<keyof typeof RULE, string> = {
    chain: 'The outermost operation is a function applied to an inner function: chain rule first.',
    product: 'The outermost operation is a product: product rule first (other rules inside it).',
    quotient: 'The outermost operation is a quotient: quotient rule first.',
    basic: 'Only powers of x, constants, sums: the power rule term by term.',
  };
  return { prompt: `Differentiating f(x) — which rule do you apply first?`, expression: `f(x) = ${c.f}`, kind: 'choice', options: choices(r, RULE[c.rule], Object.values(RULE)), answer: RULE[c.rule], why: why[c.rule] };
}

const METHOD = { sub: 'Substitution', parts: 'Integration by parts', partial: 'Partial fractions', trig: 'Trigonometric substitution', basic: 'Basic antiderivative' } as const;

function integralItem(r: () => number): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  const cases: { m: keyof typeof METHOD; f: string }[] = [
    { m: 'sub', f: '∫ 2x·cos(x²) dx' },
    { m: 'sub', f: '∫ cos x·e^(sin x) dx' },
    { m: 'sub', f: '∫ ln x / x dx' },
    { m: 'sub', f: '∫ 3x²/(x³ + 1) dx' },
    { m: 'parts', f: '∫ x·eˣ dx' },
    { m: 'parts', f: '∫ x·sin x dx' },
    { m: 'parts', f: '∫ ln x dx' },
    { m: 'parts', f: '∫ x²·eˣ dx' },
    { m: 'partial', f: '∫ 1/((x − 1)(x + 2)) dx' },
    { m: 'partial', f: '∫ (x + 3)/(x² − 1) dx' },
    { m: 'trig', f: '∫ √(4 − x²) dx' },
    { m: 'trig', f: '∫ 1/√(x² + 9) dx' },
    { m: 'basic', f: '∫ (3x² + 2x) dx' },
    { m: 'basic', f: '∫ (1/x + eˣ) dx' },
  ];
  const c = pick(r, cases);
  const why: Record<keyof typeof METHOD, string> = {
    sub: 'An inner function’s derivative is a factor of the integrand: substitute u = the inner function.',
    parts: 'A product of a polynomial (or ln) with something easy to integrate: ∫u dv = uv − ∫v du.',
    partial: 'A rational function with a factorable denominator: split into simple fractions.',
    trig: '√(a² − x²), √(x² + a²) or √(x² − a²): substitute x = a·sin θ, a·tan θ or a·sec θ.',
    basic: 'Each term has a standard antiderivative.',
  };
  return { prompt: 'Which method first?', expression: c.f, kind: 'choice', options: choices(r, METHOD[c.m], Object.values(METHOD)), answer: METHOD[c.m], why: why[c.m] };
}

// --- linear algebra -------------------------------------------------------------------------------

const SOLUTIONS = { one: 'Exactly one', none: 'None', many: 'Infinitely many' } as const;

function systemItem(r: () => number, level: 1 | 2 | 3): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  const kind = pick(r, ['one', 'none', 'many'] as const);
  const a = int(r, 1, 4) * pick(r, [1, -1]);
  const b = int(r, 1, 5) * pick(r, [1, -1]);
  const k = int(r, 2, 3) * pick(r, [1, -1]);
  const e = int(r, -6, 9);
  let second: [number, number, number];
  if (kind === 'many') second = [k * a, k * b, k * e];
  else if (kind === 'none') second = [k * a, k * b, k * e + pick(r, [1, 2, -1, 3])];
  else {
    let c = int(r, 1, 5);
    let d = int(r, -4, 5);
    if (a * d === b * c) d += 1;
    second = [c, d, int(r, -6, 9)];
  }
  const line = (x: number, y: number, rhs: number) => `${coef(x, 'x', true)}${coef(y, 'y')} = ${rhs < 0 ? `−${-rhs}` : rhs}`;
  const expression = level === 1 ? `${line(a, b, e)}\n${line(...second)}` : `${line(...second)}\n${line(a, b, e)}`;
  const why: Record<keyof typeof SOLUTIONS, string> = {
    one: 'The rows are not multiples of each other (determinant ≠ 0): one pivot per column, exactly one solution.',
    none: 'The left sides are multiples of each other but the right sides are not: the rows reduce to 0 = c ≠ 0.',
    many: 'One equation is a multiple of the other: one pivot, a free variable, infinitely many solutions.',
  };
  return { prompt: 'How many solutions?', expression, kind: 'choice', options: shuffle(r, Object.values(SOLUTIONS)), answer: SOLUTIONS[kind], why: why[kind] };
}

const matrix = (rows: readonly (readonly number[])[]): string => rows.map((row) => `[ ${row.map((n) => String(n).padStart(2, ' ')).join('  ')} ]`).join('\n');

function matrixEntryItem(r: () => number, level: 1 | 2 | 3): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  const n = level === 1 ? 2 : 3;
  const A = Array.from({ length: n }, () => Array.from({ length: n }, () => int(r, -3, 5)));
  const B = Array.from({ length: n }, () => Array.from({ length: n }, () => int(r, -3, 5)));
  const i = int(r, 0, n - 1);
  const j = int(r, 0, n - 1);
  const value = A[i]!.reduce((s, x, k) => s + x * B[k]![j]!, 0);
  return {
    prompt: `In AB, what is the entry in row ${i + 1}, column ${j + 1}?`,
    expression: `A =\n${matrix(A)}\n\nB =\n${matrix(B)}`,
    kind: 'number',
    options: [],
    answer: String(value),
    why: `Row ${i + 1} of A times column ${j + 1} of B: ${A[i]!.map((x, k) => `${x}·${B[k]![j]}`).join(' + ')} = ${value}.`,
  };
}

function determinantItem(r: () => number, level: 1 | 2 | 3): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  if (level === 1) {
    const [a, b, c, d] = [int(r, -5, 9), int(r, -5, 9), int(r, -5, 9), int(r, -5, 9)];
    return { prompt: 'det(A) = ?', expression: `A =\n${matrix([[a, b], [c, d]])}`, kind: 'number', options: [], answer: String(a * d - b * c), why: `ad − bc = ${a}·${d} − ${b}·${c} = ${a * d - b * c}.` };
  }
  const M = Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => int(r, -3, 4)));
  const [[a, b, c], [d, e, f], [g, h, k]] = M as [[number, number, number], [number, number, number], [number, number, number]];
  const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
  return { prompt: 'det(A) = ?', expression: `A =\n${matrix(M)}`, kind: 'number', options: [], answer: String(det), why: `Expanding along the first row: ${a}·(${e * k - f * h}) − ${b}·(${d * k - f * g}) + ${c}·(${d * h - e * g}) = ${det}.` };
}

// --- analysis --------------------------------------------------------------------------------------

const CONV = { zero: 'Converges to 0', one: 'Converges to 1', other: 'Converges to another number', diverges: 'Diverges' } as const;

function sequenceItem(r: () => number, level: 1 | 2 | 3): Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'> {
  const a = int(r, 2, 5);
  const cases: { c: keyof typeof CONV; s: string; why: string }[] =
    level === 1
      ? [
          { c: 'zero', s: `(1/${a})ⁿ`, why: '|r| < 1, so rⁿ → 0.' },
          { c: 'diverges', s: '(−1)ⁿ', why: 'It alternates between −1 and 1 and settles on neither.' },
          { c: 'one', s: 'n/(n + 1)', why: 'Divide top and bottom by n: 1/(1 + 1/n) → 1.' },
          { c: 'other', s: `(${a}n + 1)/(${a + 1}n)`, why: `Leading coefficients: ${a}/${a + 1}.` },
          { c: 'diverges', s: `${a}ⁿ`, why: 'r > 1, so rⁿ → ∞.' },
          { c: 'zero', s: '(−1)ⁿ/n', why: 'Bounded by 1/n → 0.' },
        ]
      : [
          { c: 'zero', s: 'sin(n)/n', why: 'Bounded numerator over n → ∞: squeeze to 0.' },
          { c: 'other', s: '(1 + 1/n)ⁿ', why: 'It is the sequence defining e.' },
          { c: 'diverges', s: 'n²/(n + 1)', why: 'It behaves like n.' },
          { c: 'zero', s: '√(n + 1) − √n', why: 'Multiply by the conjugate: 1/(√(n + 1) + √n) → 0.' },
          { c: 'one', s: 'ⁿ√n', why: 'n^(1/n) = e^(ln n / n) → e⁰ = 1.' },
          { c: 'zero', s: `${a}ⁿ/n!`, why: 'The factorial outgrows any exponential.' },
          { c: 'diverges', s: 'cos(πn)', why: 'It is (−1)ⁿ.' },
        ];
  const c = pick(r, cases);
  return { prompt: 'aₙ = … as n → ∞:', expression: `aₙ = ${c.s}`, kind: 'choice', options: shuffle(r, Object.values(CONV)), answer: CONV[c.c], why: c.why };
}

type Body = Omit<ReflexItem, 'id' | 'skill' | 'level' | 'targetMs'>;

// --- computing --------------------------------------------------------------------------------------

const bits = (n: number, width: number): string => n.toString(2).padStart(width, '0');

/** "1011₂ = 8 + 2 + 1 = 11": the place values of the ones. */
const placeSum = (n: number): string => {
  const parts = [...n.toString(2)].map((b, i, all) => (b === '1' ? String(2 ** (all.length - 1 - i)) : null)).filter((x): x is string => x !== null);
  return `${parts.join(' + ')} = ${n}`;
};

function numberBaseItem(r: () => number, level: 1 | 2 | 3): Body {
  if (level === 1) {
    const width = int(r, 4, 6);
    const n = int(r, 2 ** (width - 1), 2 ** width - 1);
    return { prompt: 'This binary number in decimal:', expression: `${bits(n, width)}₂`, kind: 'number', options: [], answer: String(n), why: `Add the place values of the ones: ${placeSum(n)}.` };
  }
  if (level === 2) {
    const n = int(r, 17, 255);
    const hex = n.toString(16).toUpperCase();
    return { prompt: 'This hexadecimal number in decimal:', expression: `0x${hex}`, kind: 'number', options: [], answer: String(n), why: `0x${hex} = ${Math.floor(n / 16)}·16 + ${n % 16} = ${n}.` };
  }
  const n = int(r, 33, 255);
  const width = n.toString(2).length;
  const answer = bits(n, width);
  // Wrong options are the answer with one bit flipped (never the leading one): each a near miss.
  const positions = shuffle(r, Array.from({ length: width - 1 }, (_, i) => i + 1)).slice(0, 3);
  const others = positions.map((p) => `${answer.slice(0, p)}${answer[p] === '1' ? '0' : '1'}${answer.slice(p + 1)}`);
  return { prompt: 'This decimal number in binary:', expression: String(n), kind: 'choice', options: shuffle(r, [answer, ...others]), answer, why: `${placeSum(n)}, so the ones stand at those places: ${answer}.` };
}

const BOOL: Readonly<Record<1 | 2 | 3, readonly { text: string; f: (a: number, b: number, c: number) => number }[]>> = {
  1: [
    { text: 'A AND B', f: (a, b) => a & b },
    { text: 'A OR B', f: (a, b) => a | b },
    { text: 'A XOR B', f: (a, b) => a ^ b },
    { text: 'NOT A AND B', f: (a, b) => (1 - a) & b },
    { text: 'A AND NOT B', f: (a, b) => a & (1 - b) },
    { text: 'NOT (A OR B)', f: (a, b) => 1 - (a | b) },
  ],
  2: [
    { text: '(A AND B) OR C', f: (a, b, c) => (a & b) | c },
    { text: 'A AND (B OR NOT C)', f: (a, b, c) => a & (b | (1 - c)) },
    { text: '(A XOR B) AND C', f: (a, b, c) => (a ^ b) & c },
    { text: 'NOT (A AND B) OR C', f: (a, b, c) => (1 - (a & b)) | c },
    { text: '(A OR B) AND NOT C', f: (a, b, c) => (a | b) & (1 - c) },
  ],
  3: [
    { text: 'A NAND (B OR C)', f: (a, b, c) => 1 - (a & (b | c)) },
    { text: '(A XOR C) OR (B AND NOT A)', f: (a, b, c) => (a ^ c) | (b & (1 - a)) },
    { text: '(A OR B) AND NOT (B AND C)', f: (a, b, c) => (a | b) & (1 - (b & c)) },
    { text: 'NOT (A XOR B) AND (B OR C)', f: (a, b, c) => (1 - (a ^ b)) & (b | c) },
    { text: '(A NOR B) OR (A AND C)', f: (a, b, c) => (1 - (a | b)) | (a & c) },
  ],
};

function booleanItem(r: () => number, level: 1 | 2 | 3): Body {
  const e = pick(r, BOOL[level]);
  const [a, b, c] = [int(r, 0, 1), int(r, 0, 1), int(r, 0, 1)];
  const value = e.f(a, b, c);
  const uses = level === 1 ? `A = ${a}, B = ${b}` : `A = ${a}, B = ${b}, C = ${c}`;
  const filled = e.text.replace(/\bA\b/g, String(a)).replace(/\bB\b/g, String(b)).replace(/\bC\b/g, String(c));
  return { prompt: 'Its value, 1 or 0:', expression: `${uses}\n\n${e.text}`, kind: 'choice', options: ['0', '1'], answer: String(value), why: `${filled} = ${value}.` };
}

function twosComplementItem(r: () => number, level: 1 | 2 | 3): Body {
  const width = level === 1 ? 4 : 8;
  const top = 2 ** (width - 1);
  const n = r() < 0.7 ? int(r, -top, -1) : int(r, 1, top - 1);
  const pattern = bits(n < 0 ? n + 2 * top : n, width);
  const why = n < 0 ? `The leading 1 counts as −${top}: −${top} + ${n + top} = ${n}.` : `The leading 0 means positive: ${placeSum(n)}.`;
  return { prompt: `This ${width}-bit two's complement number in decimal:`, expression: pattern, kind: 'number', options: [], answer: String(n), why };
}

const GROWTH = { c: 'O(1)', log: 'O(log n)', n: 'O(n)', nlog: 'O(n log n)', n2: 'O(n²)', n3: 'O(n³)' } as const;

const LOOPS: readonly { g: keyof typeof GROWTH; from: 1 | 2 | 3; code: string; why: string }[] = [
  { g: 'c', from: 1, code: 'x = a[0] + a[len(a) - 1]', why: 'Two look-ups, whatever n is.' },
  { g: 'n', from: 1, code: 'for i in range(n):\n    total += a[i]', why: 'One pass over n items.' },
  { g: 'log', from: 1, code: 'i = n\nwhile i > 1:\n    i = i // 2', why: 'Halving n reaches 1 after about log₂ n steps.' },
  { g: 'n2', from: 1, code: 'for i in range(n):\n    for j in range(n):\n        count += 1', why: 'n passes of n steps each: n·n.' },
  { g: 'nlog', from: 1, code: 'for i in range(n):\n    j = n\n    while j > 1:\n        j = j // 2', why: 'n passes, each halving: n · log n.' },
  { g: 'c', from: 2, code: 'for i in range(10):\n    total += a[i]', why: 'Ten steps, however large n is: a constant.' },
  { g: 'n', from: 2, code: 'for i in range(n):\n    s += a[i]\nfor j in range(n):\n    t += a[j]', why: 'Two passes one after the other: 2n, which grows like n.' },
  { g: 'n', from: 2, code: 'i = 0\nwhile i < n:\n    i += 2', why: 'n/2 steps still grow like n.' },
  { g: 'log', from: 2, code: 'i = 1\nwhile i < n:\n    i = i * 3', why: 'Tripling reaches n after about log₃ n steps.' },
  { g: 'n2', from: 2, code: 'for i in range(n):\n    for j in range(i):\n        count += 1', why: '0 + 1 + … + (n − 1) = n(n − 1)/2 steps.' },
  { g: 'nlog', from: 3, code: 'for i in range(n):\n    j = 1\n    while j < n:\n        j = j * 2', why: 'n passes, each doubling up to n: n · log n.' },
  { g: 'n3', from: 3, code: 'for i in range(n):\n    for j in range(n):\n        for k in range(n):\n            count += 1', why: 'Three nested passes of n: n³.' },
  { g: 'n', from: 3, code: 'for i in range(n):\n    for j in range(5):\n        count += 1', why: 'The inner loop is a fixed 5 steps: 5n grows like n.' },
];

function bigOItem(r: () => number, level: 1 | 2 | 3): Body {
  const c = pick(r, LOOPS.filter((l) => l.from <= level));
  const name = pick(r, ['a', 'data', 'xs', 'nums', 'values']);
  return { prompt: 'How does the running time grow with n?', expression: c.code.replace(/\ba\b/g, name), kind: 'choice', options: choices(r, GROWTH[c.g], Object.values(GROWTH)), answer: GROWTH[c.g], why: c.why };
}

// --- science and engineering ------------------------------------------------------------------------

const SUP: Readonly<Record<string, string>> = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
const power = (e: number): string => `10${[...String(e)].map((ch) => SUP[ch] ?? ch).join('')}`;

/** m × 10^e written out exactly, with no floating-point dust: (47, -1) → "4.7", (33, 2) → "3300". */
function decimal(m: number, e: number): string {
  if (e >= 0) return `${m}${'0'.repeat(e)}`;
  const digits = String(m).padStart(-e + 1, '0');
  const cut = digits.length + e;
  return `${digits.slice(0, cut)}.${digits.slice(cut)}`.replace(/\.?0+$/, '');
}

const PREFIX: Readonly<Record<string, number>> = { G: 9, M: 6, k: 3, '': 0, m: -3, 'µ': -6, n: -9 };
/** Which prefixes a unit is really met with. */
const UNITS: readonly { unit: string; prefixes: readonly string[] }[] = [
  { unit: 'Ω', prefixes: ['k', 'M'] },
  { unit: 'A', prefixes: ['m', 'µ'] },
  { unit: 'V', prefixes: ['m', 'k'] },
  { unit: 'F', prefixes: ['µ', 'n'] },
  { unit: 'Hz', prefixes: ['k', 'M', 'G'] },
  { unit: 'W', prefixes: ['k', 'M', 'm'] },
  { unit: 'm', prefixes: ['k', 'm', 'µ', 'n'] },
  { unit: 'g', prefixes: ['k', 'm', 'µ'] },
];

function siItem(r: () => number, level: 1 | 2 | 3): Body {
  const u = pick(r, UNITS);
  // No answer longer than a millionth or a million: a reflex is not counting zeros.
  const near = (a: string, b: string): boolean => Math.abs(PREFIX[a]! - PREFIX[b]!) <= 6;
  const common = u.prefixes.filter((p) => p === 'k' || p === 'm');
  const usable = u.prefixes.filter((p) => near(p, ''));
  const from = level === 1 && common.length > 0 ? pick(r, common) : pick(r, usable.length > 0 ? usable : u.prefixes);
  const others = u.prefixes.filter((p) => p !== from && near(p, from));
  const to = level === 3 && others.length > 0 ? pick(r, others) : '';
  // The amount: a whole number, or one with one decimal (4.7, 2.2), never more digits than a label has.
  const places = int(r, 0, 1);
  const m = places === 1 ? int(r, 11, 99) : int(r, 1, 999);
  const shift = PREFIX[from]! - PREFIX[to]!;
  const answer = decimal(m, shift - places);
  return {
    prompt: `The same amount in ${to}${u.unit}:`,
    expression: `${decimal(m, -places)} ${from}${u.unit}  =  ? ${to}${u.unit}`,
    kind: 'number',
    options: [],
    answer,
    why: `${from} = ${power(PREFIX[from]!)}${to ? `, ${to} = ${power(PREFIX[to]!)}` : ''}: multiply by ${power(shift)} → ${answer} ${to}${u.unit}.`,
  };
}

function ohmItem(r: () => number, level: 1 | 2 | 3): Body {
  const I = int(r, 1, 6);
  const R = int(r, 2, 24);
  const V = I * R;
  if (level === 1) return { prompt: 'V = ? (volts)', expression: `I = ${I} A,  R = ${R} Ω`, kind: 'number', options: [], answer: String(V), why: `V = I·R = ${I}·${R} = ${V} V.` };
  if (level === 2) {
    return r() < 0.5
      ? { prompt: 'I = ? (amperes)', expression: `V = ${V} V,  R = ${R} Ω`, kind: 'number', options: [], answer: String(I), why: `I = V/R = ${V}/${R} = ${I} A.` }
      : { prompt: 'R = ? (ohms)', expression: `V = ${V} V,  I = ${I} A`, kind: 'number', options: [], answer: String(R), why: `R = V/I = ${V}/${I} = ${R} Ω.` };
  }
  const P = I * I * R;
  return r() < 0.5
    ? { prompt: 'P = ? (watts)', expression: `I = ${I} A,  R = ${R} Ω`, kind: 'number', options: [], answer: String(P), why: `P = I²R = ${I}²·${R} = ${P} W.` }
    : { prompt: 'P = ? (watts)', expression: `V = ${V} V,  R = ${R} Ω`, kind: 'number', options: [], answer: String(P), why: `P = V²/R = ${V}²/${R} = ${P} W.` };
}

/** Pairs whose parallel resistance is a whole number of ohms. */
const PARALLEL: readonly (readonly [number, number])[] = [[6, 3], [12, 6], [10, 10], [20, 5], [12, 4], [30, 6], [8, 8], [60, 30], [4, 12], [15, 10], [18, 9], [24, 8], [40, 10], [30, 20]];

function resistorItem(r: () => number, level: 1 | 2 | 3): Body {
  if (level === 1) {
    const rs = Array.from({ length: int(r, 2, 3) }, () => int(r, 1, 47));
    const sum = rs.reduce((a, b) => a + b, 0);
    return { prompt: 'Equivalent resistance, in series (Ω):', expression: rs.map((x) => `${x} Ω`).join(' — '), kind: 'number', options: [], answer: String(sum), why: `In series they add: ${rs.join(' + ')} = ${sum} Ω.` };
  }
  const [a0, b0] = pick(r, PARALLEL);
  const k = pick(r, [1, 2, 10]);
  const [a, b] = [a0 * k, b0 * k];
  const par = (a * b) / (a + b);
  if (level === 2) {
    return { prompt: 'Equivalent resistance, in parallel (Ω):', expression: `${a} Ω ∥ ${b} Ω`, kind: 'number', options: [], answer: String(par), why: `R₁R₂/(R₁ + R₂) = ${a * b}/${a + b} = ${par} Ω.` };
  }
  const s = int(r, 1, 20);
  return { prompt: 'Equivalent resistance (Ω):', expression: `${s} Ω  +  (${a} Ω ∥ ${b} Ω)`, kind: 'number', options: [], answer: String(s + par), why: `The parallel pair is ${a * b}/${a + b} = ${par} Ω, then in series: ${s} + ${par} = ${s + par} Ω.` };
}

// --- statistics -------------------------------------------------------------------------------------

function centerItem(r: () => number, level: 1 | 2 | 3): Body {
  if (level === 2) {
    const four = Array.from({ length: 4 }, () => int(r, 1, 20));
    const sum4 = four.reduce((a, b) => a + b, 0);
    const mean = Math.round(sum4 / 4);
    const all = shuffle(r, [...four, 5 * mean - sum4]);
    return { prompt: 'The mean:', expression: all.join(',  '), kind: 'number', options: [], answer: String(mean), why: `(${all.join(' + ')})/5 = ${5 * mean}/5 = ${mean}.` };
  }
  const count = level === 1 ? 5 : 6;
  const xs = Array.from({ length: count }, () => int(r, 1, 40));
  const sorted = [...xs].sort((a, b) => a - b);
  const median = count % 2 === 1 ? sorted[2]! : (sorted[2]! + sorted[3]!) / 2;
  const why = count % 2 === 1 ? `In order: ${sorted.join(', ')}; the middle one is ${median}.` : `In order: ${sorted.join(', ')}; the middle two are ${sorted[2]} and ${sorted[3]}, so (${sorted[2]} + ${sorted[3]})/2 = ${median}.`;
  return { prompt: 'The median:', expression: xs.join(',  '), kind: 'number', options: [], answer: String(median), why };
}

function zItem(r: () => number, level: 1 | 2 | 3): Body {
  const mu = pick(r, [50, 60, 70, 100]);
  const sigma = pick(r, [2, 4, 8, 10]);
  const z = level === 1 ? pick(r, [-2, -1, 1, 2]) : pick(r, [-1.5, -0.5, 0.5, 1.5, 2.5, -2.5]);
  const x = mu + z * sigma;
  if (level === 3) return { prompt: 'Which value x has this z-score?', expression: `μ = ${mu},  σ = ${sigma},  z = ${z}`, kind: 'number', options: [], answer: String(x), why: `x = μ + zσ = ${mu} + ${z}·${sigma} = ${x}.` };
  return { prompt: 'z = ?', expression: `x = ${x},  μ = ${mu},  σ = ${sigma}`, kind: 'number', options: [], answer: String(z), why: `z = (x − μ)/σ = (${x} − ${mu})/${sigma} = ${z}.` };
}

// --- chemistry --------------------------------------------------------------------------------------

/** Rounded atomic masses, as general-chemistry courses give them; the prompt always states them. */
const MASS: Readonly<Record<string, number>> = { H: 1, C: 12, N: 14, O: 16, Na: 23, Mg: 24, S: 32, Cl: 35.5, K: 39, Ca: 40 };
const SUB = (n: number): string => (n === 1 ? '' : [...String(n)].map((d) => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]).join(''));

const COMPOUNDS: Readonly<Record<1 | 2 | 3, readonly { formula: string; atoms: Readonly<Record<string, number>> }[]>> = {
  1: [
    { formula: `H${SUB(2)}O`, atoms: { H: 2, O: 1 } },
    { formula: `CO${SUB(2)}`, atoms: { C: 1, O: 2 } },
    { formula: 'NaCl', atoms: { Na: 1, Cl: 1 } },
    { formula: `NH${SUB(3)}`, atoms: { N: 1, H: 3 } },
    { formula: `CH${SUB(4)}`, atoms: { C: 1, H: 4 } },
    { formula: 'HCl', atoms: { H: 1, Cl: 1 } },
    { formula: 'KCl', atoms: { K: 1, Cl: 1 } },
  ],
  2: [
    { formula: `H${SUB(2)}SO${SUB(4)}`, atoms: { H: 2, S: 1, O: 4 } },
    { formula: 'NaOH', atoms: { Na: 1, O: 1, H: 1 } },
    { formula: `CaCO${SUB(3)}`, atoms: { Ca: 1, C: 1, O: 3 } },
    { formula: `HNO${SUB(3)}`, atoms: { H: 1, N: 1, O: 3 } },
    { formula: 'MgO', atoms: { Mg: 1, O: 1 } },
    { formula: `C${SUB(2)}H${SUB(6)}`, atoms: { C: 2, H: 6 } },
    { formula: `SO${SUB(2)}`, atoms: { S: 1, O: 2 } },
  ],
  3: [
    { formula: `C${SUB(6)}H${SUB(12)}O${SUB(6)}`, atoms: { C: 6, H: 12, O: 6 } },
    { formula: `Ca(OH)${SUB(2)}`, atoms: { Ca: 1, O: 2, H: 2 } },
    { formula: `Mg(NO${SUB(3)})${SUB(2)}`, atoms: { Mg: 1, N: 2, O: 6 } },
    { formula: `Na${SUB(2)}CO${SUB(3)}`, atoms: { Na: 2, C: 1, O: 3 } },
    { formula: `(NH${SUB(4)})${SUB(2)}SO${SUB(4)}`, atoms: { N: 2, H: 8, S: 1, O: 4 } },
    { formula: `C${SUB(2)}H${SUB(5)}OH`, atoms: { C: 2, H: 6, O: 1 } },
    { formula: `CaCl${SUB(2)}`, atoms: { Ca: 1, Cl: 2 } },
  ],
};

function molarItem(r: () => number, level: 1 | 2 | 3): Body {
  const c = pick(r, COMPOUNDS[level]);
  const atoms = Object.entries(c.atoms);
  const total = Math.round(atoms.reduce((s, [el, n]) => s + MASS[el]! * n, 0) * 10) / 10;
  return {
    prompt: `Molar mass in g/mol, with ${atoms.map(([el]) => `${el} = ${MASS[el]}`).join(', ')}:`,
    expression: c.formula,
    kind: 'number',
    options: [],
    answer: String(total),
    why: `${atoms.map(([el, n]) => (n === 1 ? `${MASS[el]}` : `${n}·${MASS[el]}`)).join(' + ')} = ${total} g/mol.`,
  };
}

// --- the drill ----------------------------------------------------------------------------------------

const TARGET_MS: Readonly<Record<ReflexSkill, readonly [number, number, number]>> = {
  'number-base': [12000, 15000, 15000],
  'boolean-value': [8000, 12000, 15000],
  'twos-complement': [12000, 20000, 20000],
  'big-o': [8000, 10000, 12000],
  'si-units': [8000, 10000, 12000],
  'ohms-law': [7000, 9000, 12000],
  resistors: [10000, 15000, 20000],
  center: [12000, 15000, 18000],
  'z-score': [12000, 15000, 15000],
  'molar-mass': [12000, 18000, 25000],
  'ode-type': [8000, 10000, 12000],
  'limit-form': [7000, 9000, 11000],
  'derivative-rule': [5000, 7000, 9000],
  'integral-method': [7000, 9000, 11000],
  'system-solutions': [9000, 11000, 13000],
  'matrix-entry': [20000, 40000, 40000],
  determinant: [15000, 45000, 45000],
  'sequence-limit': [7000, 9000, 11000],
};

/** One item, from a seed: the same seed always gives the same item, on the desk or the phone. */
export function reflexItem(skill: ReflexSkill, level: 1 | 2 | 3, seed: number, reach = 99): ReflexItem {
  const r = rng(seed);
  const body =
    skill === 'ode-type' ? odeItem(r, level, reach)
    : skill === 'limit-form' ? limitItem(r, reach)
    : skill === 'derivative-rule' ? derivativeItem(r, level)
    : skill === 'integral-method' ? integralItem(r)
    : skill === 'system-solutions' ? systemItem(r, level)
    : skill === 'matrix-entry' ? matrixEntryItem(r, level)
    : skill === 'determinant' ? determinantItem(r, level)
    : skill === 'sequence-limit' ? sequenceItem(r, level)
    : skill === 'number-base' ? numberBaseItem(r, level)
    : skill === 'boolean-value' ? booleanItem(r, level)
    : skill === 'twos-complement' ? twosComplementItem(r, level)
    : skill === 'big-o' ? bigOItem(r, level)
    : skill === 'si-units' ? siItem(r, level)
    : skill === 'ohms-law' ? ohmItem(r, level)
    : skill === 'resistors' ? resistorItem(r, level)
    : skill === 'center' ? centerItem(r, level)
    : skill === 'z-score' ? zItem(r, level)
    : molarItem(r, level);
  return { id: `${skill}:${level}:${seed}:${reach}`, skill, level, targetMs: TARGET_MS[skill][level - 1]!, ...body };
}

/** A drill: `count` items of one skill, seeded, so it can be replayed and checked. */
export function reflexDrill(skill: ReflexSkill, level: 1 | 2 | 3, seed: number, count = 10, reach = 99): ReflexItem[] {
  const out: ReflexItem[] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < count && i < count * 6; i++) {
    const item = reflexItem(skill, level, (seed + i * 7919) >>> 0, reach);
    if (seen.has(item.expression)) continue;
    seen.add(item.expression);
    out.push(item);
  }
  return out;
}

/** Right or wrong: an option must match exactly; a number must equal the answer. */
export function reflexCorrect(item: ReflexItem, response: string): boolean {
  if (item.kind === 'choice') return response.trim() === item.answer;
  const cleaned = response.trim().replace(/^[−–]/, '-').replace(',', '.');
  // A plain decimal number only: JavaScript would also read 0xA6 or 0b101, which in the
  // number-base drill is the question typed back, not an answer.
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cleaned)) return false;
  return Number(cleaned) === Number(item.answer);
}

/**
 * The next level for a skill, from recent answers: up when nearly all are right and quick, down
 * when too many are wrong. A reflex is speed and accuracy together.
 */
export function nextLevel(current: 1 | 2 | 3, recent: readonly { correct: boolean; ms: number; targetMs: number }[]): 1 | 2 | 3 {
  if (recent.length < 8) return current;
  const right = recent.filter((a) => a.correct).length / recent.length;
  const quick = recent.filter((a) => a.correct && a.ms <= a.targetMs).length / recent.length;
  if (right >= 0.9 && quick >= 0.7 && current < 3) return (current + 1) as 2 | 3;
  if (right < 0.6 && current > 1) return (current - 1) as 1 | 2;
  return current;
}
