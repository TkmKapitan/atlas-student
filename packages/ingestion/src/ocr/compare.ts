/**
 * Comparing two readings of the same page.
 *
 * This file is where the system's confidence in an OCR result actually comes from. A vision
 * model will happily report a number for its own certainty, and that number is worth nothing:
 * a model that has invented a sentence is exactly as sure of it as one that has read a
 * sentence. §20's rule against a single arbitrary AI score applies here as much as it does to
 * mastery.
 *
 * So confidence is measured instead. The page is transcribed twice under different decoding
 * conditions, and the two readings are aligned line by line. Where the model genuinely read
 * the page, the readings agree almost character for character. Where it was guessing, they
 * diverge — and the divergence is visible, per line, to the student.
 *
 * The first reading is the spine. A line that appears only in the second is reported
 * separately rather than merged in: text that one reading of the page did not contain is not
 * something this system will quietly write into the student's notes.
 */

/** Lines are compared within this many positions of each other. */
const ALIGNMENT_BAND = 14;

/** Above this, two lines are the same line with noise; below it they are different readings. */
export const SAME_LINE = 0.86;

/** Cost of leaving a line unmatched, in similarity units. */
const GAP_PENALTY = 0.42;

/** Full edit distance is quadratic; past this length the trigram estimate is used instead. */
const EDIT_DISTANCE_LIMIT = 400;

export interface AlignedLine {
  /** The first reading's text — what will be stored. */
  readonly text: string;
  /** The second reading's text, when it differed. */
  readonly alternative: string | null;
  /** 0..1. Exactly 1 means both readings produced the same characters. */
  readonly agreement: number;
  /** The two readings gave this line different numbers. Treated as a hard disagreement. */
  readonly numbersDiffer: boolean;
}

export interface Agreement {
  readonly lines: readonly AlignedLine[];
  /** Lines the second reading produced and the first did not. Never merged into `lines`. */
  readonly extraLines: readonly string[];
  /** Character-weighted mean agreement, 0..1. */
  readonly score: number;
  readonly agreedLines: number;
  readonly totalLines: number;
  /** Lines where the readings disagreed about a number. Never merely a low score. */
  readonly numericConflicts: number;
}

/**
 * Normalise for comparison only.
 *
 * The stored text keeps its original characters. This exists so that a curly quote in one
 * reading and a straight one in the other do not register as the model being unsure about
 * the sentence — that is a rendering difference, not a reading difference.
 */
export function normaliseForCompare(line: string): string {
  return line
    .normalize('NFKC')
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    // Written as an escape rather than the character itself: a literal non-breaking space in
    // source is invisible to every reviewer and survives exactly one careless copy-paste.
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * The numbers in a line, in order.
 *
 * Numbers get their own comparison because character similarity badly misprices them. "The
 * midterm is worth 40% of the grade" and the same sentence with 60% are 97% identical as
 * characters and completely different as facts — and it is exactly those lines a syllabus
 * extractor goes looking for. Anything that changes a digit is a disagreement, full stop.
 */
export function numbersIn(line: string): string {
  return (normaliseForCompare(line).match(/\d+(?:[.,]\d+)?/g) ?? []).join('|');
}

/** How far a line is trusted once its numbers turn out not to match. */
const NUMERIC_CONFLICT_CEILING = 0.35;

/** Normalised edit distance as a similarity in 0..1. */
export function similarity(a: string, b: string): number {
  const x = normaliseForCompare(a);
  const y = normaliseForCompare(b);
  if (x === y) return 1;
  if (x.length === 0 || y.length === 0) return 0;

  if (x.length > EDIT_DISTANCE_LIMIT || y.length > EDIT_DISTANCE_LIMIT) {
    return trigramSimilarity(x, y);
  }

  const distance = editDistance(x, y);
  return 1 - distance / Math.max(x.length, y.length);
}

/**
 * Align two readings and score their agreement.
 *
 * Needleman–Wunsch over lines, restricted to a band: two transcriptions of one page never
 * drift far apart, and the band turns a quadratic alignment into a linear one so a hundred-line
 * page compares in milliseconds.
 */
export function compareReadings(first: string, second: string): Agreement {
  const a = splitLines(first);
  const b = splitLines(second);

  if (a.length === 0) {
    return { lines: [], extraLines: b, score: 0, agreedLines: 0, totalLines: 0, numericConflicts: 0 };
  }
  if (b.length === 0) {
    return {
      lines: a.map((text) => ({ text, alternative: null, agreement: 0, numbersDiffer: false })),
      extraLines: [],
      score: 0,
      agreedLines: 0,
      totalLines: a.length,
      numericConflicts: 0,
    };
  }

  const keysA = a.map(trigrams);
  const keysB = b.map(trigrams);

  // score[i][j] = best alignment of a[0..i) against b[0..j). Cells outside the band are
  // unreachable rather than merely expensive, which is what keeps the recurrence honest.
  // Only the band is stored — row i holds columns i-BAND .. i+BAND+1 — because a hostile
  // reply of half a million short lines would otherwise ask for gigabytes of matrix here,
  // and the orchestrator's character cap does not bound the line count.
  const width = 2 * ALIGNMENT_BAND + 2;
  const score = new Float64Array((a.length + 1) * width).fill(Number.NEGATIVE_INFINITY);
  const from = new Uint8Array((a.length + 1) * width); // 0 diagonal, 1 up (a gap), 2 left (b gap)

  // Cell (i, j) lives at column j - i + BAND of row i. Outside the stored band a cell is
  // unreachable, exactly as it was in the full matrix.
  const cellScore = (i: number, j: number): number => {
    const c = j - i + ALIGNMENT_BAND;
    return c >= 0 && c < width ? score[i * width + c]! : Number.NEGATIVE_INFINITY;
  };
  const cellFrom = (i: number, j: number): number => {
    const c = j - i + ALIGNMENT_BAND;
    return c >= 0 && c < width ? from[i * width + c]! : 0;
  };

  score[ALIGNMENT_BAND] = 0; // cell (0, 0)
  for (let i = 1; i <= a.length && i <= ALIGNMENT_BAND; i++) {
    score[i * width + (ALIGNMENT_BAND - i)] = -GAP_PENALTY * i;
    from[i * width + (ALIGNMENT_BAND - i)] = 1;
  }
  for (let j = 1; j <= b.length && j <= ALIGNMENT_BAND; j++) {
    score[j + ALIGNMENT_BAND] = -GAP_PENALTY * j;
    from[j + ALIGNMENT_BAND] = 2;
  }

  for (let i = 1; i <= a.length; i++) {
    const lo = Math.max(1, i - ALIGNMENT_BAND);
    const hi = Math.min(b.length, i + ALIGNMENT_BAND);
    const row = i * width;
    for (let j = lo; j <= hi; j++) {
      const match = cellScore(i - 1, j - 1) + jaccard(keysA[i - 1]!, keysB[j - 1]!);
      const skipA = cellScore(i - 1, j) - GAP_PENALTY;
      const skipB = cellScore(i, j - 1) - GAP_PENALTY;

      let best = match;
      let dir = 0;
      if (skipA > best) {
        best = skipA;
        dir = 1;
      }
      if (skipB > best) {
        best = skipB;
        dir = 2;
      }
      score[row + (j - i + ALIGNMENT_BAND)] = best;
      from[row + (j - i + ALIGNMENT_BAND)] = dir;
    }
  }

  // Walk back. Pairs become lines with a measured agreement; unmatched second-reading lines
  // become `extraLines`.
  const lines: AlignedLine[] = [];
  const extras: string[] = [];
  let i = a.length;
  let j = b.length;

  while (i > 0 || j > 0) {
    const cell = cellScore(i, j);
    const dir = cellFrom(i, j);
    if (i > 0 && j > 0 && Number.isFinite(cell) && dir === 0) {
      const exact = similarity(a[i - 1]!, b[j - 1]!);
      const numbersDiffer = numbersIn(a[i - 1]!) !== numbersIn(b[j - 1]!);
      lines.push({
        text: a[i - 1]!,
        alternative: exact >= 1 ? null : b[j - 1]!,
        agreement: numbersDiffer ? Math.min(exact, NUMERIC_CONFLICT_CEILING) : exact,
        numbersDiffer,
      });
      i--;
      j--;
    } else if (i > 0 && (j === 0 || dir === 1 || !Number.isFinite(cell))) {
      lines.push({ text: a[i - 1]!, alternative: null, agreement: 0, numbersDiffer: false });
      i--;
    } else {
      extras.push(b[j - 1]!);
      j--;
    }
  }

  lines.reverse();
  extras.reverse();

  // Weighted by line length: disagreeing about a page number is not the same as disagreeing
  // about a sentence, and an unweighted mean would treat them identically.
  let weighted = 0;
  let weight = 0;
  let agreed = 0;
  for (const line of lines) {
    const w = Math.max(1, normaliseForCompare(line.text).length);
    weighted += line.agreement * w;
    weight += w;
    if (line.agreement >= SAME_LINE) agreed++;
  }
  // Lines only the second reading saw count against the score: either the first dropped
  // content or the second invented it, and both are reasons to doubt the page.
  for (const extra of extras) weight += Math.max(1, normaliseForCompare(extra).length);

  return {
    lines,
    extraLines: extras,
    score: weight === 0 ? 0 : weighted / weight,
    agreedLines: agreed,
    totalLines: lines.length,
    numericConflicts: lines.filter((l) => l.numbersDiffer).length,
  };
}

// --- internals ---------------------------------------------------------------

function splitLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

function trigrams(line: string): Set<string> {
  const s = normaliseForCompare(line);
  const set = new Set<string>();
  if (s.length <= 3) {
    set.add(s);
    return set;
  }
  for (let i = 0; i + 3 <= s.length; i++) set.add(s.slice(i, i + 3));
  return set;
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const gram of small) if (large.has(gram)) shared++;
  return shared / (a.size + b.size - shared);
}

function trigramSimilarity(a: string, b: string): number {
  return jaccard(trigrams(a), trigrams(b));
}

/** Levenshtein, two rows at a time. */
function editDistance(a: string, b: string): number {
  let previous = new Uint32Array(b.length + 1);
  let current = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j;

  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[b.length]!;
}
