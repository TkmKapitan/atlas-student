/**
 * Working out which course a document belongs to.
 *
 * The point of a general "drop anything here" intake is that the student stops sorting things for
 * the machine. That only works if the machine is willing to be wrong out loud: a document filed
 * against the wrong course does not look like an error, it looks like a course that has quietly
 * acquired somebody else's exam weights. So this returns a decision *and* a confidence, and the
 * caller is expected to ask when confidence is low rather than pick the top score.
 *
 * Three kinds of evidence, weighted by how hard they are to produce by accident:
 *
 *   **The course code.** `CME 1211` appearing in the text is nearly conclusive — codes are unique
 *   within a university and essentially never occur in prose about a different course. Weighted
 *   accordingly, and matched loosely enough to survive `CME1211`, `CME-1211` and a line break
 *   between the letters and the digits.
 *
 *   **The title.** Real signal, but weaker: "Introduction to Programming" shares most of its words
 *   with three other courses in the same department. Scored on the *distinctive* words only —
 *   words shared by many candidate courses tell you nothing, so they are discounted the way a
 *   search engine discounts common terms.
 *
 *   **The topics.** A document that mentions eight of a course's fourteen weekly topics is about
 *   that course even if it never names it, which is the case for a lecture handout. Weak per hit
 *   and strong in aggregate.
 *
 * Everything is folded for Turkish before comparison, because `İNTEGRAL`, `integral` and `İntegral`
 * are one word and `toLowerCase()` disagrees on two of them.
 */

/** A course the document might belong to, reduced to what can be matched against. */
export interface CourseCandidate {
  readonly id: string;
  readonly code: string | null;
  readonly title: string;
  /** Weekly topics, outcomes — anything short and specific to this course. */
  readonly topics: readonly string[];
}

export interface CourseMatch {
  readonly courseId: string;
  readonly score: number;
  /** Why it scored, in the order the evidence was found. Shown to the student, so it is prose. */
  readonly why: readonly string[];
}

export type RoutingVerdict = 'confident' | 'ambiguous' | 'unknown';

export interface Routing {
  readonly verdict: RoutingVerdict;
  /** The winner, when there is one worth naming. Null when nothing scored at all. */
  readonly best: CourseMatch | null;
  /** Everything that scored, best first — what the student picks from when asked. */
  readonly ranked: readonly CourseMatch[];
  readonly reason: string;
}

/**
 * Above this, a single candidate is worth acting on without asking.
 *
 * Set where a bare course-code hit clears it and nothing else does on its own. Filing a document
 * against the wrong course is expensive to notice and annoying to undo; asking is cheap.
 */
export const CONFIDENT_SCORE = 0.55;

/**
 * And it has to be this far clear of the runner-up.
 *
 * Two courses scoring 0.6 and 0.58 is not a decision, it is a coin toss with extra steps — most
 * often "Physics I" and "Physics II", where being wrong is both easy and invisible.
 */
export const CONFIDENT_MARGIN = 0.18;

// --- text ----------------------------------------------------------------------------

const TURKISH: Readonly<Record<string, string>> = {
  ç: 'c', Ç: 'c', ğ: 'g', Ğ: 'g', ı: 'i', İ: 'i', I: 'i',
  ö: 'o', Ö: 'o', ş: 's', Ş: 's', ü: 'u', Ü: 'u',
};

/** One casing, one alphabet. `İntegral`, `INTEGRAL` and `integral` all land on `integral`. */
export function fold(text: string): string {
  return text
    .replace(/[çÇğĞıİIöÖşŞüÜ]/g, (c) => TURKISH[c] ?? c)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
}

/** Words worth matching on: folded, and short noise dropped. */
export function words(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3);
}

/**
 * A course code as it might appear anywhere.
 *
 * `CME 1211`, `CME1211`, `CME-1211`, and the same split across a line break, all have to match the
 * stored `CME 1211`. Built as a pattern rather than by normalising the whole document, because the
 * document is megabytes and the codes are a handful.
 */
function codePattern(code: string): RegExp | null {
  const m = /^([A-Za-zÇĞİÖŞÜçğıöşü]{2,6})\s*(\d{3,4})$/.exec(code.trim());
  if (!m) return null;
  const letters = (m[1] ?? '').replace(/[^A-Za-zÇĞİÖŞÜçğıöşü]/g, '');
  const digits = m[2] ?? '';
  // Not `\b` before the letters: a code often follows a bracket or a slash.
  return new RegExp(`(?:^|[^a-z0-9])${letters}[\\s\\-_.]{0,3}${digits}(?![0-9])`, 'i');
}

// --- scoring --------------------------------------------------------------------------

const WEIGHT = {
  /** Nearly conclusive on its own. */
  code: 0.6,
  /** The whole distinctive title present, in order. */
  titleExact: 0.35,
  /** Per distinctive title word, capped below `titleExact`. */
  titleWord: 0.06,
  /** Per weekly topic mentioned, capped: eight topics is not eight times one topic. */
  topic: 0.05,
} as const;

const TOPIC_CAP = 0.3;
const TITLE_WORD_CAP = 0.3;

/**
 * Rank the candidates against the document's text.
 *
 * Deterministic and total: the same text and the same courses always produce the same order, ties
 * broken by course id, because an intake that files a document differently on a retry is worse
 * than one that asks.
 */
export function routeToCourse(
  candidates: readonly CourseCandidate[],
  text: string,
): Routing {
  if (candidates.length === 0) {
    return { verdict: 'unknown', best: null, ranked: [], reason: 'There are no courses to file this against yet.' };
  }

  const haystack = text.slice(0, 200_000);
  const folded = fold(haystack);
  const present = new Set(words(haystack));

  // How many candidates share each title word: a word in half of them is not evidence.
  const spread = new Map<string, number>();
  for (const candidate of candidates) {
    for (const word of new Set(words(candidate.title))) {
      spread.set(word, (spread.get(word) ?? 0) + 1);
    }
  }

  const ranked: CourseMatch[] = [];

  for (const candidate of candidates) {
    let score = 0;
    const why: string[] = [];

    if (candidate.code !== null && candidate.code.trim().length > 0) {
      const pattern = codePattern(candidate.code);
      if (pattern !== null && pattern.test(haystack)) {
        score += WEIGHT.code;
        why.push(`the code ${candidate.code} appears in it`);
      }
    }

    const titleWords = [...new Set(words(candidate.title))];
    const distinctive = titleWords.filter((word) => (spread.get(word) ?? 0) === 1);

    if (titleWords.length > 0 && folded.includes(fold(candidate.title))) {
      score += WEIGHT.titleExact;
      why.push('its full title appears in it');
    } else if (distinctive.length > 0) {
      const hits = distinctive.filter((word) => present.has(word));
      if (hits.length > 0) {
        score += Math.min(TITLE_WORD_CAP, hits.length * WEIGHT.titleWord);
        why.push(`${hits.length} of its distinctive title words appear (${hits.slice(0, 4).join(', ')})`);
      }
    }

    const topicHits = candidate.topics.filter((topic) => {
      const folded_ = fold(topic);
      return folded_.length >= 6 && folded.includes(folded_);
    });
    if (topicHits.length > 0) {
      score += Math.min(TOPIC_CAP, topicHits.length * WEIGHT.topic);
      why.push(`${topicHits.length} of its weekly topics are mentioned`);
    }

    if (score > 0) ranked.push({ courseId: candidate.id, score: Math.round(score * 1000) / 1000, why });
  }

  ranked.sort((a, b) => b.score - a.score || a.courseId.localeCompare(b.courseId));

  const best = ranked[0] ?? null;
  if (best === null) {
    return {
      verdict: 'unknown',
      best: null,
      ranked: [],
      reason: 'Nothing in it names a course, a title or a topic ATLAS knows about.',
    };
  }

  const runnerUp = ranked[1]?.score ?? 0;
  const clear = best.score - runnerUp >= CONFIDENT_MARGIN;

  if (best.score >= CONFIDENT_SCORE && clear) {
    return { verdict: 'confident', best, ranked, reason: best.why.join('; ') };
  }

  /*
   * Why it is asking, and the tie is reported before the weakness.
   *
   * Both can be true at once — two courses matching weakly and equally — and of the two the tie is
   * the more useful thing to say, because it tells the student the question is "which of these",
   * not "is this anything at all".
   */
  return {
    verdict: 'ambiguous',
    best,
    ranked,
    reason: !clear
      ? 'Two courses match it about equally well.'
      : 'There is some sign of a course in it, but not enough to file it without asking.',
  };
}
