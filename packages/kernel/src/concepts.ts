/**
 * The ideas a question needs, and how much a question looks like the lecturer's.
 *
 * Two jobs, both about a question before it is asked.
 *
 * **Which ideas it rests on.** "Find a set whose supremum is not in the set but whose infimum is"
 * cannot be answered by someone who does not know what a supremum is, and asking it
 * anyway measures the vocabulary, not the mathematics. So before a question, the ideas it names
 * are found — from a short lexicon of the subjects this programme teaches, widened per course by
 * the terms its own book and its own board define — and each is checked or taught first.
 *
 * **How exam-like it is.** A book sets forty problems a section; the lecturer asks two. The ones
 * worth doing first are the ones shaped like what this lecturer asks: the same ideas, the same
 * kind of task ("prove", "give an example", "compute"). That is measured
 * against the questions the lecturer really set — never a model's opinion — so the screen can say
 * "like Quiz 1, question 1: both ask for a proof about a supremum".
 */

import { fold } from './routing.ts';

export type ConceptGroup = 'analysis' | 'linear_algebra' | 'ode' | 'programming';

export interface LexiconEntry {
  readonly key: string;
  readonly name: string;
  readonly group: ConceptGroup;
  /** Matched against folded text. */
  readonly pattern: RegExp;
}

const e = (key: string, name: string, group: ConceptGroup, pattern: RegExp): LexiconEntry => ({ key, name, group, pattern });

/**
 * Ordered from the most specific idea to the most general, so a question about "the supremum of a
 * bounded set" is first about the supremum.
 */
export const LEXICON: readonly LexiconEntry[] = [
  e('supremum', 'supremum (least upper bound)', 'analysis', /\b(supremum|sup|least upper bounds?|en kucuk ust sinir)\b/),
  e('infimum', 'infimum (greatest lower bound)', 'analysis', /\b(infimum|inf|greatest lower bounds?|en buyuk alt sinir)\b/),
  e('completeness', 'the completeness axiom', 'analysis', /\b(completeness|complete ordered field|tamlik)\b/),
  e('archimedean', 'the Archimedean Property', 'analysis', /\b(archimedean|arsimet\w*)\b/),
  e('density', 'density of Q in R', 'analysis', /\b(dense|density|yogun\w*)\b/),
  e('ordered-field', 'ordered field axioms', 'analysis', /\b(ordered fields?|field axioms?|order axioms?|trichotomy|sirali cisim|cisim aksiyom\w*)\b/),
  e('cauchy', 'Cauchy sequence', 'analysis', /\bcauchy\b/),
  e('bolzano-weierstrass', 'the Bolzano–Weierstrass Theorem', 'analysis', /\b(bolzano|weierstrass)\b/),
  e('monotone', 'monotone sequences / Monotone Convergence', 'analysis', /\b(monotone|monotonic|monoton\w*|increasing sequence|decreasing sequence)\b/),
  e('subsequence', 'subsequence', 'analysis', /\b(subsequences?|alt diziler?)\b/),
  e('series', 'series and partial sums', 'analysis', /\b(series|seriler?|partial sums?)\b/),
  e('convergence', 'convergence of a sequence (epsilon–N)', 'analysis', /\b(converges?|convergent|convergence|yakinsa\w*|limit of (a|the) sequence)\b/),
  e('epsilon', 'epsilon-neighbourhoods', 'analysis', /\b(epsilon|neighbou?rhoods?|komsuluk\w*)\b/),
  e('upper-bound', 'upper bound / bounded above', 'analysis', /\b(upper bounds?|bounded above|ust sinir\w*|ustten sinirli)\b/),
  e('lower-bound', 'lower bound / bounded below', 'analysis', /\b(lower bounds?|bounded below|alt sinir\w*|alttan sinirli)\b/),
  e('max-min', 'maximum and minimum of a set', 'analysis', /\b(maximum|minimum|en buyuk eleman|en kucuk eleman)\b/),
  e('countable', 'countable and uncountable sets', 'analysis', /\b(countabl[ey]|uncountable|sayilabilir\w*|sayilamaz)\b/),
  e('cardinality', 'cardinality, one-to-one and onto', 'analysis', /\b(cardinality|bijection|bijective|one-to-one|1-1|onto|birebir|orten)\b/),
  e('induction', 'proof by induction', 'analysis', /\b(induction|tumevarim)\b/),
  e('triangle', 'the triangle inequality', 'analysis', /\b(triangle inequality|ucgen esitsizligi)\b/),
  e('compact', 'compact sets (Heine–Borel)', 'analysis', /\b(compact\w*|kompakt|heine.?borel)\b/),
  e('open-closed', 'open and closed sets, limit points', 'analysis', /\b(open sets?|closed sets?|limit points?|accumulation points?|acik kume|kapali kume|yigilma noktasi)\b/),
  e('uniform-continuity', 'uniform continuity', 'analysis', /\buniform(ly)? continu\w*|duzgun surekli\w*/),
  e('continuity', 'continuity', 'analysis', /\b(continuous|continuity|surekli\w*)\b/),
  e('mvt', 'the Mean Value Theorem', 'analysis', /\b(mean value theorem|ortalama deger teoremi)\b/),
  e('derivative', 'the derivative', 'analysis', /\b(derivatives?|differentiable|differentiation|turev\w*)\b/),
  e('riemann', 'the Riemann integral (Darboux sums)', 'analysis', /\b(riemann|integrable|darboux|upper sums?|lower sums?)\b/),
  e('integral', 'the integral', 'analysis', /\b(integrals?|integration|integral\w*)\b/),
  e('limit', 'the limit of a function', 'analysis', /\b(limit of (a|the) function|limits?|limit\w*)\b/),
  e('lhopital', "L'Hôpital's rule", 'analysis', /\bl.?hopital\b/),

  e('rref', 'row echelon form', 'linear_algebra', /\b(row echelon|reduced row|rref|echelon|eselon\w*)\b/),
  e('rank', 'the rank of a matrix', 'linear_algebra', /\b(rank|rank of|rutbe\w*)\b/),
  e('homogeneous-system', 'homogeneous and inhomogeneous systems', 'linear_algebra', /\b(homogeneous (linear )?systems?|inhomogeneous|non-?homogeneous systems?|homojen (lineer )?sistem\w*)\b/),
  e('elimination', 'Gaussian elimination and row operations', 'linear_algebra', /\b(gaussian elimination|gauss.?jordan|gauss elimination|row operations?|elementary row|row reduc\w*)\b/),
  e('linear-system', 'systems of linear equations', 'linear_algebra', /\b(systems? of (linear )?equations|linear systems?|inconsistent|consistent system|denklem sistem\w*)\b/),
  e('determinant', 'the determinant', 'linear_algebra', /\b(determinants?|cofactors?|cramer|determinant\w*)\b/),
  e('inverse', 'the inverse of a matrix', 'linear_algebra', /\b(inverse matri\w*|invertible|nonsingular|singular matri\w*|ters matris)\b/),
  e('transpose', 'the transpose', 'linear_algebra', /\btranspose\w*\b/),
  e('eigen', 'eigenvalues and eigenvectors', 'linear_algebra', /\b(eigenvalues?|eigenvectors?|ozdeger\w*|ozvektor\w*)\b/),
  e('independence', 'linear independence', 'linear_algebra', /\b(linearly (in)?dependent|linear (in)?dependence|lineer (bagimsiz|bagimli)\w*)\b/),
  e('basis', 'basis and dimension', 'linear_algebra', /\b(basis|bases|dimension|taban|boyut)\b/),
  e('span', 'span', 'linear_algebra', /\b(span|spanned|spanning|spans|gerer)\b/),
  e('subspace', 'vector spaces and subspaces', 'linear_algebra', /\b(vector spaces?|subspaces?|alt uzay\w*|vektor uzay\w*)\b/),
  e('fundamental-subspaces', 'null space, column space and row space', 'linear_algebra', /\b(null ?space|nullspace|kernel|column space|row space|left nullspace|cekirdek)\b/),
  e('linear-map', 'linear transformations', 'linear_algebra', /\b(linear (transformations?|maps?)|lineer donusum\w*)\b/),
  e('orthogonal', 'dot product, orthogonality and projection', 'linear_algebra', /\b(dot product|inner product|orthogonal\w*|orthonormal|ortogonal|projections?|izdusum)\b/),
  e('hyperplane', 'hyperplanes', 'linear_algebra', /\bhyperplanes?\b/),
  e('matrix', 'matrix algebra', 'linear_algebra', /\b(matrix|matrices|matris\w*)\b/),

  e('integrating-factor', 'integrating factors', 'ode', /\b(integrating factors?|integrasyon carpani)\b/),
  e('exact', 'exact equations', 'ode', /\b(exact (equations?|differential)|tam diferansiyel)\b/),
  e('separable', 'separable equations', 'ode', /\b(separable|degiskenlerine ayrilabilir)\b/),
  e('bernoulli', 'Bernoulli equations', 'ode', /\bbernoulli\b/),
  e('homogeneous', 'homogeneous equations', 'ode', /\b(homogeneous|homojen)\b/),
  e('first-order-linear', 'first-order linear equations', 'ode', /\b(first.order linear|linear first.order|birinci mertebe\w*)\b/),
  e('ivp', 'initial value problems', 'ode', /\b(initial value problems?|initial conditions?|baslangic deger\w*)\b/),
  e('existence', 'existence and uniqueness', 'ode', /\b(existence and uniqueness|picard|lipschitz)\b/),
  e('characteristic', 'the characteristic equation', 'ode', /\b(characteristic (equation|polynomial)|karakteristik denklem)\b/),
  e('wronskian', 'the Wronskian', 'ode', /\bwronskian\b/),

  e('recursion', 'recursion', 'programming', /\b(recursion|recursive|ozyineleme\w*)\b/),
  e('loop', 'loops', 'programming', /\b(for loops?|while loops?|loops?|dongu\w*)\b/),
  e('list', 'lists and arrays', 'programming', /\b(arrays?|lists?)\b/),
  e('complexity', 'running time and complexity', 'programming', /\b(complexity|big.?o|running time|karmasiklik)\b/),
  e('function', 'functions and parameters', 'programming', /\b(functions? (call|definition)|parameters?|return value|fonksiyon\w*)\b/),
];

/** The concept groups a course teaches, read from its own topic titles and outcomes. */
export function groupsOf(courseText: string): Set<ConceptGroup> {
  const folded = fold(courseText).replace(/\s+/g, ' ');
  const hits = new Map<ConceptGroup, number>();
  for (const entry of LEXICON) {
    if (entry.pattern.test(folded)) hits.set(entry.group, (hits.get(entry.group) ?? 0) + 1);
  }
  // One stray word ("matrix" in an analysis outcome) does not make a course about it.
  const top = Math.max(0, ...hits.values());
  return new Set([...hits.entries()].filter(([, n]) => n >= 2 || n === top).map(([g]) => g));
}

export interface ConceptRef {
  readonly key: string;
  readonly name: string;
  readonly pattern: RegExp;
}

/** A pattern for a term a book or a board defined: its words, in order, as whole words. */
export function termPattern(term: string): RegExp {
  const words = fold(term)
    .replace(/[^a-z0-9 -]/g, ' ')
    .split(/[\s-]+/)
    .filter((w) => w.length > 0)
    .map((w) => (w.length > 4 && w.endsWith('s') ? `${w.slice(0, -1)}s?` : `${w}s?`));
  return new RegExp(`\\b${words.join('[\\s-]+')}\\b`);
}

export const conceptKey = (term: string): string =>
  fold(term).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** The ideas a text names, most specific first, at most `max`. */
export function conceptsIn<T extends ConceptRef>(text: string, refs: readonly T[], max = 4): T[] {
  const folded = fold(text).replace(/\s+/g, ' ');
  const out: T[] = [];
  for (const ref of refs) {
    if (out.length >= max) break;
    if (ref.pattern.test(folded) && !out.some((o) => o.key === ref.key)) out.push(ref);
  }
  return out;
}

export type TaskForm = 'prove' | 'compute' | 'decide' | 'example' | 'define' | 'other';

/** What a question asks the student to do. */
export function taskForm(text: string): TaskForm {
  const f = fold(text);
  if (/\b(give an example|provide an example|find an example|produce an|construct an?|ornek ver\w*)\b/.test(f)) return 'example';
  if (/\b(decide (whether|which|if)|true or false|determine whether|is it (true|possible)|dogru mu|yanlis mi)\b/.test(f)) return 'decide';
  if (/\b(prove|show that|show|verify|demonstrate|justify|explain why|kanitla\w*|gosteriniz|gosterin|ispatla\w*)\b/.test(f)) return 'prove';
  if (/\b(write a (formal )?definition|define|state the definition|tanimla\w*)\b/.test(f)) return 'define';
  if (/\b(find|compute|calculate|evaluate|determine|solve|hesapla\w*|bulunuz|bulun|coz\w*)\b/.test(f)) return 'compute';
  return 'other';
}

export interface LikenessRef {
  readonly id: string;
  readonly label: string;
  readonly form: TaskForm;
  readonly concepts: readonly string[];
}

export interface Likeness {
  /** 0..1. */
  readonly score: number;
  readonly likeId: string | null;
  readonly why: string;
}

const FORM_WORDS: Readonly<Record<TaskForm, string>> = {
  prove: 'ask for a proof',
  compute: 'ask for a computation',
  decide: 'ask you to decide whether something holds',
  example: 'ask for an example (or that it is impossible)',
  define: 'ask for a definition',
  other: 'ask the same kind of thing',
};

/**
 * How much a candidate looks like the questions this lecturer really set.
 *
 * The ideas it shares with the closest one count most, then whether it asks for the same kind of
 * work. With nothing to compare against, a proof or a computation on the section's own ideas is
 * still the likeliest shape for a university mathematics paper, and the answer says that is all
 * it is.
 */
export function examLikeness(
  candidate: { readonly form: TaskForm; readonly concepts: readonly string[]; readonly length: number },
  refs: readonly LikenessRef[],
  names: ReadonlyMap<string, string> = new Map(),
): Likeness {
  const long = candidate.length > 900 ? 0.85 : 1;
  if (refs.length === 0) {
    const base = candidate.form === 'prove' || candidate.form === 'compute' ? 0.35 : candidate.form === 'example' || candidate.form === 'decide' ? 0.3 : 0.2;
    return { score: base * long, likeId: null, why: 'No questions from this lecturer are on file yet, so this is ranked by the kind of task alone.' };
  }

  let best: Likeness = { score: 0, likeId: null, why: '' };
  for (const ref of refs) {
    const a = new Set(candidate.concepts);
    const b = new Set(ref.concepts);
    const shared = [...a].filter((k) => b.has(k));
    const union = new Set([...a, ...b]).size;
    const overlap = union === 0 ? 0 : shared.length / union;
    const proofish = new Set<TaskForm>(['prove', 'decide', 'example']);
    const form = candidate.form === ref.form ? 1 : proofish.has(candidate.form) && proofish.has(ref.form) ? 0.4 : 0;
    const score = (0.6 * overlap + 0.4 * form) * long;
    if (score > best.score) {
      const about = shared.map((k) => names.get(k) ?? k).slice(0, 3).join(', ');
      const parts = [
        form === 1 ? `both ${FORM_WORDS[ref.form]}` : null,
        about.length > 0 ? `both are about ${about}` : null,
      ].filter((x): x is string => x !== null);
      best = { score, likeId: ref.id, why: parts.length > 0 ? `Like ${ref.label}: ${parts.join(', and ')}.` : `Loosely like ${ref.label}.` };
    }
  }
  return { ...best, score: Math.round(best.score * 100) / 100 };
}

/**
 * The term a definition defines, from its sentence.
 *
 * "A set A ⊆ R is bounded above if…" → "bounded above"; "A real number s is the least upper bound
 * for a set…" → "least upper bound"; "A sequence is a function whose domain is N" → "sequence".
 */
export function definedTerm(sentence: string): string | null {
  const s = sentence.replace(/\s+/g, ' ').trim();
  const subject = /^(?:an?|the)\s+([a-z][a-z -]{2,30}?)\s+is\s+an?\s+(function|set|number|rule|collection|map|list)\b/i.exec(s);
  if (subject) return subject[1]!.trim().toLowerCase();
  const same = /\bhas the same ([a-z]+)\b/i.exec(s);
  if (same) return same[1]!.toLowerCase();
  const is = /\bis (?:called |said to be )?(?:an? |the )?([a-z][a-z' -]{2,40}?)(?=\s+(?:of|for|if|provided|when|to|on|in)\b|\s*[,.(:]|$)/i.exec(s);
  if (is) {
    const term = is[1]!.trim().toLowerCase();
    if (/^(not|also|then|true|false|equal|given|defined|satisfied|a|an|the|that|this|these|those|it|which|there|such|one|called|said|now|clear|easy)\b/.test(term)) return null;
    if (!term.includes(' ') && term.length < 4) return null;
    return term;
  }
  const converges = /\b(converges|diverges)\b/i.exec(s);
  return converges ? converges[1]!.toLowerCase() : null;
}
