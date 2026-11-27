/**
 * Which week of the syllabus a piece of writing is about.
 *
 * Two things arrive with no topic attached: a photograph of a board, and a question the student
 * remembers from a quiz. Both are worth more filed under the week they belong to — the photo sits
 * next to the reading for that week, and the question is asked when that week is being revised —
 * and both say what they are about in the words of the subject rather than the words of the
 * syllabus. A board headed "sup T = 2" never says "The Completeness Property".
 *
 * So the text is widened by a short list of concepts the early-year syllabi it was first built
 * for are written in, and then scored against each topic title by the words they share. The
 * list is short on purpose: every entry is a claim that one word means another, and a long list
 * of loose claims files everything under whichever week has the most generic title. The answer
 * carries the words that matched, so the screen can say why.
 */

import { fold, words } from './routing.ts';

export interface TopicRef {
  readonly id: string;
  readonly title: string;
  readonly weekNo: number | null;
}

export interface TopicMatch {
  readonly topicId: string;
  readonly weekNo: number | null;
  readonly score: number;
  /** The topic's own words that the text contained, directly or through a concept. */
  readonly matched: readonly string[];
}

/**
 * Words that mean a topic without naming it.
 *
 * Keyed by what appears in the writing; the values are words a syllabus title would use. Folded
 * (no diacritics, lower case) and matched on word stems, so "sequences" and "sequence" agree.
 */
const CONCEPTS: readonly (readonly [RegExp, readonly string[]])[] = [
  [/\b(sup|inf|supremum|infimum|upper bound|lower bound|least upper|greatest lower|ust sinir|alt sinir|en kucuk ust)\b/, ['completeness', 'axiom', 'supremum', 'infimum', 'bound', 'real']],
  [/\b(archimedean|arsimet)\b/, ['completeness', 'archimedean', 'real']],
  [/\b(sequence|sequences|dizi|diziler|converge|convergent|convergence|yakinsak|monotone|cauchy)\b/, ['sequence', 'limit', 'convergence', 'monotone', 'cauchy']],
  [/\b(subsequence|subsequences|alt dizi|bolzano|weierstrass)\b/, ['subsequence', 'bolzano', 'weierstrass']],
  [/\b(series|seri|seriler|partial sum)\b/, ['series', 'convergence']],
  [/\b(continuous|continuity|surekli|sureklilik)\b/, ['continuity', 'continuous', 'function']],
  [/\b(derivative|differentiable|turev|turevlenebilir)\b/, ['derivative', 'differentiation', 'differentiable']],
  [/\b(integral|riemann|integrable)\b/, ['integral', 'integration', 'riemann']],
  [/\b(countable|uncountable|sayilabilir|cardinality|bijection|bijective)\b/, ['countable', 'cardinality', 'set', 'function']],
  [/\b(induction|tumevarim)\b/, ['induction', 'proof']],
  [/\b(open set|closed set|compact|kompakt|limit point|yigilma)\b/, ['topology', 'open', 'closed', 'compact', 'set']],
  [/\b(matrix|matrices|matris)\b/, ['matrix']],
  [/\b(rref|ref|row echelon|eselon|gauss|gaussian|row reduction|row reduce|elimination)\b/, ['echelon', 'form', 'gaussian', 'elimination', 'reduction']],
  [/\b(systems? of (linear )?equations|linear system|denklem sistemi)\b/, ['system', 'linear', 'equation']],
  [/\b(determinant|determinan)\b/, ['determinant']],
  [/\b(eigenvalue|eigenvector|ozdeger|ozvektor)\b/, ['eigenvalue', 'eigenvector', 'diagonalization']],
  [/\b(subspace|span|basis|dimension|alt uzay|taban|boyut|vector space|vektor uzayi)\b/, ['vector', 'space', 'subspace', 'basis', 'dimension', 'span']],
  [/\b(linearly independent|linear independence|lineer bagimsiz)\b/, ['independence', 'linear', 'basis']],
  [/\b(inverse matrix|invertible|ters matris)\b/, ['inverse', 'matrix', 'matrices']],
  [/\b(ode|dy dx|separable|integrating factor|bernoulli|exact equation|homogeneous equation|diferansiyel denklem)\b/, ['differential', 'equation', 'first', 'order', 'separable', 'exact', 'linear']],
  [/\b(characteristic equation|second order|ikinci mertebe|wronskian)\b/, ['second', 'order', 'linear', 'homogeneous', 'characteristic']],
  [/\b(laplace)\b/, ['laplace', 'transform']],
  [/\b(algorithm|pseudocode|loop|array|recursion|algoritma|dongu)\b/, ['algorithm', 'loop', 'array', 'recursion', 'programming']],
];

/** Title words that say nothing about which week it is. */
const GENERIC = new Set([
  'introduction', 'intro', 'review', 'basic', 'basics', 'concept', 'concepts', 'properties',
  'property', 'applications', 'application', 'examples', 'example', 'theory', 'theorem',
  'theorems', 'some', 'with', 'and', 'the', 'their', 'its', 'for', 'part', 'midterm', 'exam',
  'final', 'quiz', 'week', 'general', 'definition', 'definitions', 'problems', 'solving',
]);

/** Crude but consistent: "sequences" and "sequence", "matrices" and "matrix" become one stem. */
function stem(word: string): string {
  // "compactness" and "compact sets", "completeness" and "complete ordered field".
  if (word.endsWith('ness') && word.length > 7) return word.slice(0, -4);
  if (word.endsWith('ices')) return `${word.slice(0, -4)}ix`;
  if (word.endsWith('ies') && word.length > 5) return `${word.slice(0, -3)}y`;
  if (word.endsWith('es') && word.length > 5 && /(ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 4) return word.slice(0, -1);
  return word;
}

/** Everything the text says, plus what it means. */
export function conceptWords(text: string): Set<string> {
  const folded = fold(text).replace(/\s+/g, ' ');
  const out = new Set(words(folded).map(stem));
  for (const [pattern, implied] of CONCEPTS) {
    if (pattern.test(folded)) for (const word of implied) out.add(stem(word));
  }
  return out;
}

/**
 * The topic this text is most about, or null when nothing is convincing.
 *
 * A topic scores by the share of its own meaningful title words the text contains, with a small
 * bonus for each extra word, so a two-word title matched on both beats a six-word title matched
 * on one. `maxWeek` limits the answer to what had been taught by then — a photo from week three is
 * not about week eleven, however the words fall.
 */
export function matchTopic(
  text: string,
  topics: readonly TopicRef[],
  options: { maxWeek?: number | null } = {},
): TopicMatch | null {
  const said = conceptWords(text);
  if (said.size === 0) return null;
  const plain = new Set(words(text).map(stem));

  let best: TopicMatch | null = null;
  for (const topic of topics) {
    if (options.maxWeek != null && topic.weekNo !== null && topic.weekNo > options.maxWeek) continue;

    const own = [...new Set(words(topic.title).filter((w) => !GENERIC.has(w) && w.length >= 4).map(stem))];
    if (own.length === 0) continue;

    const matched = own.filter((w) => said.has(w));
    if (matched.length === 0) continue;

    // Words the text actually used count a little more than words a concept implied.
    const direct = matched.filter((w) => plain.has(w)).length;
    const score = matched.length / own.length + 0.1 * (matched.length - 1) + 0.05 * direct;
    const better =
      best === null ||
      score > best.score ||
      // On a tie the earlier week wins: a board rarely runs ahead of the syllabus.
      (score === best.score && (topic.weekNo ?? 99) < (best.weekNo ?? 99));
    if (better) best = { topicId: topic.id, weekNo: topic.weekNo, score, matched };
  }

  return best !== null && best.score >= 0.34 ? best : null;
}


/**
 * Which syllabus week each of a book's sections teaches.
 *
 * A catalogue week is one long line — "Sequences: Convergence. Rules for limits. Cauchy
 * sequences." — and a book section is one short title — "Limits of Sequences". Matched whole, the long line scores low against everything. So each week is split
 * into its pieces and every section title is scored against them, counting only pieces that share
 * a word the title actually uses ("Uniform Convergence and Differentiation" is not about "limits
 * of sequences", whatever "convergence" implies).
 *
 * Then the sections are lined up with the weeks **in order**: a book and a syllabus teach in
 * roughly the same sequence, so the assignment that scores best overall while never sending a
 * later section to an earlier week wins (a small dynamic programme; a section may also go
 * nowhere). That is what keeps a section on limits of functions, read after a chapter on
 * compactness, out of the week on limits of sequences, and an early chapter on series out of week
 * 14 when the syllabus still has twelve weeks to teach after it. Introductory, closing and project
 * sections introduce rather than teach, and are left out.
 */
export function assignSections<S extends { readonly title: string }>(
  topics: readonly TopicRef[],
  sections: readonly S[],
): Map<string, S[]> {
  const weeks = [...new Set(topics.map((t) => t.weekNo).filter((w): w is number => w !== null))].sort((a, b) => a - b);
  const pieces = topics.flatMap((t) =>
    t.weekNo === null
      ? []
      : t.title
          .split(/[:.;]/)
          .map((p) => p.trim())
          .filter((p) => p.length >= 4)
          .map((p) => ({ topicId: t.id, week: t.weekNo!, ref: { id: t.id, title: p, weekNo: t.weekNo } })),
  );

  // How well section i fits week k, and through which topic.
  const score = sections.map((section) => {
    const row = weeks.map(() => ({ value: 0, topicId: '' }));
    if (/^(discussion|epilogue|project|summary|review|exercises|appendix)\b/i.test(section.title)) return row;
    const said = new Set(words(section.title).map(stem));
    for (const piece of pieces) {
      const m = matchTopic(section.title, [piece.ref]);
      if (!m || m.score < 0.5 || !m.matched.some((w) => said.has(w))) continue;
      const k = weeks.indexOf(piece.week);
      if (m.score > row[k]!.value) row[k] = { value: m.score, topicId: piece.topicId };
    }
    return row;
  });

  // f[s]: best total with the last assigned week at index s - 1 (s = 0: nothing assigned yet).
  const K = weeks.length;
  let f: number[] = Array.from({ length: K + 1 }, (_, s) => (s === 0 ? 0 : -Infinity));
  const parents: { prev: number; assigned: boolean }[][] = [];
  for (let i = 0; i < sections.length; i++) {
    const g = [...f];
    const parent = f.map((_, s) => ({ prev: s, assigned: false }));
    let bestVal = -Infinity;
    let bestIdx = 0;
    const prefix = f.map((value, s) => {
      if (value > bestVal) {
        bestVal = value;
        bestIdx = s;
      }
      return { value: bestVal, index: bestIdx };
    });
    for (let k = 0; k < K; k++) {
      const s = score[i]![k]!.value;
      if (s <= 0) continue;
      const before = prefix[k + 1]!;
      if (before.value + s > g[k + 1]!) {
        g[k + 1] = before.value + s;
        parent[k + 1] = { prev: before.index, assigned: true };
      }
    }
    parents.push(parent);
    f = g;
  }

  let state = f.indexOf(Math.max(...f));
  const out = new Map<string, S[]>();
  for (let i = sections.length - 1; i >= 0; i--) {
    const p = parents[i]![state]!;
    if (p.assigned) {
      const cell = score[i]![state - 1]!;
      out.set(cell.topicId, [sections[i]!, ...(out.get(cell.topicId) ?? [])]);
    }
    state = p.prev;
  }
  return out;
}

/**
 * `matchTopic`, against each piece of a catalogue week as well as the whole line. A short phrase
 * — "compactness", from "Quiz 2 will not cover compactness" — is lost against a six-concept line,
 * and found at once against the piece "Compactness".
 */
export function matchTopicByPieces(
  text: string,
  topics: readonly TopicRef[],
  options: { maxWeek?: number | null } = {},
): TopicMatch | null {
  const pieces = topics.flatMap((t) =>
    [t.title, ...t.title.split(/[:.;]/)]
      .map((p) => p.trim())
      .filter((p) => p.length >= 4)
      .map((p, i) => ({ id: `${t.id}#${i}`, title: p, weekNo: t.weekNo })),
  );
  const m = matchTopic(text, pieces, options);
  return m ? { ...m, topicId: m.topicId.slice(0, m.topicId.lastIndexOf('#')) } : null;
}
