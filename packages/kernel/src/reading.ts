/**
 * Finding where a topic is actually taught in the books the student already has.
 *
 * The problem this solves is the one that makes "open your textbook and study Integrals" useless
 * advice: nobody has a book called Integrals. They have a 900-page PDF in which integrals start
 * somewhere around page 340, and the twenty seconds of scrolling to find that is exactly the
 * friction that turns a study session into a scroll session.
 *
 * So: score every page of every document belonging to the course against the topic, take the best
 * page, and grow it into a span while the pages either side are still about the same thing. A span
 * rather than a page because a section is never one page, and a span that stops when the score
 * stops rather than a fixed window because sections are not a fixed length either.
 *
 * What gets weighed, hardest-to-fake first:
 *
 *   **The topic named as a heading.** A page that opens with the topic's name is a page about the
 *   topic. This is the strongest signal available without a real index, and it is what separates
 *   the chapter opening from the twelve later pages that merely mention it.
 *
 *   **The whole phrase in the body.** "Belirli integral" appearing as a phrase means more than the
 *   two words appearing on the same page for unrelated reasons.
 *
 *   **The distinctive words.** Per word, capped, and only for words that carry information — the
 *   words shared by every topic in a maths book say nothing about which page you want.
 *
 *   **Density.** Ten mentions on one page beats one mention on ten pages, with sharply diminishing
 *   returns so a glossary page listing every term once does not out-score the chapter.
 *
 * Everything folds for Turkish first, because a Turkish textbook writes the heading as `INTEGRAL`
 * and the body as `integral`, and `toLowerCase()` disagrees on the dotted capital — silently
 * losing exactly the heading match that mattered most.
 *
 * Pure: no IO, no clock, no model. Given the same pages it returns the same span, which is what
 * lets the student be told *why* this reading and not another one.
 */

import { fold, words } from './routing.ts';

/** One page of one document, reduced to what can be matched against. */
export interface ReadingPage {
  readonly documentId: string;
  readonly documentTitle: string;
  readonly pageNo: number;
  /** The page's text layer. Empty is fine and scores zero rather than throwing. */
  readonly text: string;
}

/** What is being looked for. */
export interface ReadingSubject {
  readonly label: string;
  /**
   * Other names for the same thing — a Turkish topic in an English book, or the other way round.
   * Scored lower than the label itself, because an alias is a guess about vocabulary.
   */
  readonly aliases?: readonly string[];
  /**
   * Words on so many of the course's pages that they say nothing about which page is meant —
   * "differential" and "equations" in a differential-equations course. See `commonWords`.
   */
  readonly common?: ReadonlySet<string>;
}

export interface ReadingSpan {
  readonly documentId: string;
  readonly documentTitle: string;
  readonly firstPage: number;
  readonly lastPage: number;
  /** 0..1. The best single page's score, not the span's average. */
  readonly score: number;
  /** Why this span, in the order the evidence was found. Shown to the student verbatim. */
  readonly why: readonly string[];
  /** The page that scored best — where the reader opens. */
  readonly bestPage: number;
  /**
   * How much of the topic that page names, 0..1: 1 when it names the topic outright, otherwise the
   * share of the topic's distinctive words on it. A weak match that covers most of the topic is a
   * page worded differently; one that covers two words of seven is a coincidence.
   */
  readonly coverage?: number;
}

export interface ReadingSearch {
  readonly found: ReadingSpan | null;
  /** The best span in each *other* document, best first. What "wrong book?" offers. */
  readonly alternatives: readonly ReadingSpan[];
  readonly reason: string;
}

/**
 * Below this, nothing is proposed at all.
 *
 * Deliberately not "the best page we found", because the best page of a book that does not cover
 * the topic is still a page about something else, and opening it wastes more of the student's
 * attention than an honest "I could not find this" does.
 */
export const READING_FOUND_SCORE = 0.3;

/**
 * A neighbouring page joins the span while it scores at least this fraction of the best page.
 *
 * Low, because the second page of a section legitimately scores much lower than the first — the
 * name is in the heading on page one and taken as read afterwards.
 */
export const READING_CONTINUE_RATIO = 0.28;

/** However good the run looks, a "section" longer than this is a false positive. */
export const READING_MAX_SPAN = 14;

/**
 * What counts as a heading: the topic named on one of the first few lines, and that line short.
 *
 * Both halves are load-bearing. Position alone matches a page whose opening paragraph happens to
 * use the word, and shortness alone matches a caption at the bottom. A real heading is a short
 * line at the top, and requiring both is what stops "the integral of a sum is the sum of the
 * integrals" — a sentence, not a heading — from scoring like a chapter opening.
 */
const HEADING_LINES = 3;
const HEADING_MAX_CHARS = 80;

/**
 * Under this many words, a page is a fragment rather than a page of teaching.
 *
 * Set low enough that a lecture slide with a title and three bullets still counts as teaching,
 * because for a lot of courses the slides are the only book there is.
 */
const SUBSTANCE_WORDS = 20;

/** What a page's score is multiplied by once it is judged a list rather than teaching. */
const THIN_PAGE_FACTOR = 0.3;

/**
 * Does this page list things, rather than explain one?
 *
 * The contents page and the index are the two pages in any book that name every topic in it, and
 * without this test they win every search — which is the failure a student notices first, because
 * "study Integrals" would open the table of contents every single time.
 *
 * Recognised by shape, not by the words "contents" or "index", which are missing from plenty of
 * both and present in chapters about set theory. The shape that actually distinguishes them is
 * the **page reference**: nearly every line of a contents page or an index ends in the number of
 * the page it points at, often after a row of dots. Nothing else in a book does that.
 *
 * The obvious test — short lines — was tried first and is wrong, which an integration test caught
 * against a real extracted PDF. Extraction gives one line per *rendered* line, so an ordinary
 * paragraph of a textbook arrives as a column of sixty-character lines and looks exactly like a
 * list. Requiring digits somewhere on the line does not save it either: a page of a maths book is
 * full of digits. Only the trailing page number separates the two.
 */
function looksLikeList(text: string): boolean {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length < 4) return false;

  const total = lines.reduce((sum, line) => sum + line.length, 0);
  if (total / lines.length > 60) return false;

  /*
   * Ends in a page reference.
   *
   * Deliberately not fussy about what comes before the digits. A real contents page extracted
   * out of a real PDF comes back as `7.2 Power Series211` — the dot
   * leaders collapse and the page number is welded onto the last word, so a rule that wanted a
   * space or a comma first missed every line of it and called a table of contents a chapter.
   *
   * Prose does not set off this rule, because prose lines end wherever the column ran out —
   * mid-clause, on a word. Needing most of the page's lines to end in a number is what keeps
   * the two apart, not the punctuation in front of it.
   */
  const referenced = lines.filter((l) => /\d{1,4}\s*$/.test(l)).length;
  return referenced / lines.length >= 0.6;
}

/**
 * A preface, a contents page, an index: told by the running head. A preface is written as prose,
 * so the list test above does not catch it — and a good one walks through every chapter, which makes
 * it the best match for every topic of a book (every topic would open at its preface).
 */
const FRONT_MATTER =
  /^(?:[ivxlc]+\s+)?(preface|contents|table of contents|foreword|acknowledg\w*|index|bibliography|references|önsöz|onsoz|içindekiler|icindekiler|kaynakça|kaynakca|dizin)\b(?:\s+[ivxlc\d]+)?\s*$/i;
const FRONT_MATTER_FACTOR = 0.15;
const firstLine = (text: string): string => text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
/**
 * Front matter, recognised in the first few lines rather than the first: a page of notes exported
 * from a tablet starts with the date it was written ("1 Ocak 2031 Çarşamba 10:00") and only then
 * "Table of Contents" — and that contents page, naming every topic of the term, opened for every
 * topic of the term.
 */
const isFrontMatter = (text: string): boolean =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 3)
    // A slide's text often arrives as one line: a "Contents" slide listing the term's weeks would
    // otherwise open every week of the course.
    // A lecture's own "Outline" slide lists every section of that lecture the same way.
    .some((l) => FRONT_MATTER.test(l) || /^(?:table of contents|contents|içindekiler|icindekiler|outline|overview|agenda|ana hatlar|konular)\b(?!\s+of\b)/i.test(l));

/** Two words the same but for one letter added, dropped or changed ("bernouli", "bernoulli"). */
function nearlySame(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 6) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** A phrase on the page, word by word, each word allowed one slip of spelling. */
function fuzzyPhrase(tokens: readonly string[], phrase: readonly string[]): boolean {
  if (phrase.length === 0 || phrase.length > tokens.length) return false;
  outer: for (let start = 0; start + phrase.length <= tokens.length; start++) {
    for (let k = 0; k < phrase.length; k++) {
      if (!nearlySame(tokens[start + k] ?? '', phrase[k] ?? '')) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * The words a course's pages share too widely to point at any one of them: those on at least
 * `share` of the pages. Needs enough pages to say so — a five-page handout has no "usually".
 */
export function commonWords(pages: readonly ReadingPage[], share = 0.35): ReadonlySet<string> {
  if (pages.length < 8) return new Set();
  const seen = new Map<string, number>();
  for (const page of pages) {
    for (const w of new Set(words(page.text))) seen.set(w, (seen.get(w) ?? 0) + 1);
  }
  const out = new Set<string>();
  for (const [w, n] of seen) if (n / pages.length >= share) out.add(w);
  return out;
}

const WEIGHT = {
  heading: 0.45,
  phrase: 0.35,
  /** Per distinctive word present, capped below `phrase`. */
  word: 0.1,
  wordCap: 0.3,
  /** Per repeat of the phrase beyond the first, with the cap doing the diminishing. */
  density: 0.06,
  densityCap: 0.18,
  /** An alias hit is worth about half a label hit. */
  aliasPhrase: 0.18,
} as const;

/** Words too common in any textbook to say anything about which page you want. */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'ders', 'konu', 'bolum', 'giris',
  'introduction', 'chapter', 'section', 'problem', 'problems', 'exercise', 'exercises',
  'example', 'examples', 'theory', 'method', 'methods', 'analysis', 'genel', 'temel',
  'theorem', 'theorems', 'definition', 'definitions', 'lemma', 'proof', 'corollary', 'remark', 'note', 'notes',
  'midterm', 'final', 'exam', 'quiz', 'skipped', 'teorem', 'tanim', 'ornek',
]);

/** Count non-overlapping occurrences of a folded needle in folded text. */
function occurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    count += 1;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return count;
}

interface Scored {
  readonly page: ReadingPage;
  readonly score: number;
  readonly why: readonly string[];
  readonly coverage?: number;
}

/**
 * How much one page looks like the place this topic is taught.
 *
 * Exported because the score is shown to the student next to the page, and a number nobody can
 * reproduce is a number nobody should be asked to trust.
 */
export function scorePage(page: ReadingPage, subject: ReadingSubject): { score: number; why: string[]; coverage: number } {
  const text = fold(page.text);
  if (text.trim().length === 0) return { score: 0, why: [], coverage: 0 };
  let coverage = 0;

  const label = fold(subject.label).trim();
  const why: string[] = [];
  let score = 0;

  const hits = label.length > 0 ? occurrences(text, label) : 0;
  const headingLines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, HEADING_LINES)
    .filter((line) => line.length <= HEADING_MAX_CHARS);
  // The heading names the topic outright — or carries every word that sets it apart, each allowed
  // one slip ("Bernouli" for "Bernoulli"), in a course where every page says differential equations.
  const keyWords = [...new Set(words(subject.label).filter((w) => !STOP.has(w) && !subject.common?.has(w) && w.length >= 8))];
  const inHeading =
    label.length > 0 &&
    (headingLines.some((line) => line.includes(label)) ||
      // One word only: two everyday words of the course ("linear", "systems") sit in plenty of
      // headings that are not this topic's.
      (keyWords.length === 1 &&
        headingLines.some((line) => {
          const lineWords = words(line);
          return keyWords.every((k) => lineWords.some((w) => nearlySame(w, k) || (k.length < 6 && w === k)));
        })));

  if (inHeading) {
    score += WEIGHT.heading;
    why.push(`"${subject.label}" is in the heading of page ${page.pageNo}`);
  }

  if (hits > 0) {
    coverage = 1;
    score += WEIGHT.phrase;
    if (!inHeading) why.push(`"${subject.label}" appears on page ${page.pageNo}`);

    const extra = Math.min(WEIGHT.densityCap, (hits - 1) * WEIGHT.density);
    if (extra > 0) {
      score += extra;
      why.push(`mentioned ${hits} times on this page`);
    }
  }

  // The distinctive words, for the case where the book words the topic differently — "definite
  // integral" against a topic stored as "integral hesabi" shares one word, and that is the hit.
  // Words every page of the course uses are left out: a page "covering differential, equations"
  // in a differential-equations course covers nothing in particular.
  const distinctive = [...new Set(words(subject.label).filter((w) => !STOP.has(w) && !subject.common?.has(w)))];
  let tokens: string[] | null = null;
  const pageWords = (): string[] => (tokens ??= words(page.text));
  if (hits === 0 && distinctive.length > 0) {
    // One letter's slip allowed for longer words: "Bernouli" still finds "Bernoulli".
    const present = distinctive.filter((w) => text.includes(w) || (w.length >= 6 && pageWords().some((p) => nearlySame(p, w))));
    if (present.length > 0) {
      coverage = Math.max(coverage, present.length / distinctive.length);
      score += Math.min(WEIGHT.wordCap, present.length * WEIGHT.word);
      why.push(`covers ${present.join(', ')}`);
    }
  }

  for (const alias of subject.aliases ?? []) {
    const folded = fold(alias).trim();
    if (folded.length === 0 || folded === label) continue;
    const aliasWords = words(alias);
    // A phrase of words the whole course uses is no evidence of anything.
    if (aliasWords.length > 0 && aliasWords.every((w) => subject.common?.has(w) || STOP.has(w))) continue;
    if (text.includes(folded) || (aliasWords.length >= 2 && aliasWords.some((w) => w.length >= 6) && fuzzyPhrase(pageWords(), aliasWords))) {
      score += WEIGHT.aliasPhrase;
      why.push(`also called "${alias}" here`);
      break; // One alias is evidence; five aliases is not five times the evidence.
    }
  }

  if (score > 0) {
    const wordCount = text.split(/\s+/).filter((w) => w.length > 0).length;
    // Two different failures, two different sentences: "it is an index" and "there is barely
    // anything on this page" send the student to look at very different things.
    if (FRONT_MATTER.test(firstLine(page.text)) || isFrontMatter(page.text)) {
      score *= FRONT_MATTER_FACTOR;
      why.push(`page ${page.pageNo} is the book's preface or contents, which mention everything`);
    } else if (looksLikeList(page.text)) {
      score *= THIN_PAGE_FACTOR;
      why.push(`page ${page.pageNo} lists it rather than teaching it`);
    } else if (wordCount < SUBSTANCE_WORDS) {
      score *= THIN_PAGE_FACTOR;
      why.push(`page ${page.pageNo} has only ${wordCount} words on it`);
    }
  }

  return { score: Math.min(1, score), why, coverage };
}

/**
 * Grow the best page into the section around it.
 *
 * Walks outwards while neighbours keep scoring and stops at a gap rather than at a page count, so
 * a three-page section stays three pages and a chapter stays a chapter. One dead page (a figure
 * plate, or a page whose text layer failed) is stepped over; two in a row end the run, because
 * that is the difference between a blank page inside a section and the section being over.
 */
function grow(scores: Map<number, number>, best: number, floor: number): { first: number; last: number } {
  const at = (n: number): number => scores.get(n) ?? 0;

  let first = best;
  let last = best;

  for (let n = best - 1, skipped = 0; n >= 1 && best - n < READING_MAX_SPAN; n -= 1) {
    if (!scores.has(n)) break;
    if (at(n) >= floor) {
      first = n;
      skipped = 0;
    } else if (skipped === 0) {
      skipped = 1;
    } else {
      break;
    }
  }

  for (let n = best + 1, skipped = 0; scores.has(n) && n - first < READING_MAX_SPAN; n += 1) {
    if (at(n) >= floor) {
      last = n;
      skipped = 0;
    } else if (skipped === 0) {
      skipped = 1;
    } else {
      break;
    }
  }

  return { first, last };
}

function spanFor(pages: readonly Scored[]): ReadingSpan | null {
  let best: Scored | null = null;
  for (const candidate of pages) {
    if (best === null || candidate.score > best.score) best = candidate;
  }
  if (best === null || best.score <= 0) return null;

  const scores = new Map(pages.map((p) => [p.page.pageNo, p.score]));
  const { first, last } = grow(scores, best.page.pageNo, best.score * READING_CONTINUE_RATIO);

  const why = [...best.why];
  if (last > first) {
    why.push(`pages ${first}-${last} keep talking about it, so the whole run is offered`);
  }

  return {
    documentId: best.page.documentId,
    documentTitle: best.page.documentTitle,
    firstPage: first,
    lastPage: last,
    score: best.score,
    bestPage: best.page.pageNo,
    why,
    coverage: best.coverage ?? 0,
  };
}

/**
 * Where to open, and what else it could have been.
 *
 * Every document gets its own span rather than one global winner, because "this topic is in the
 * lecture slides *and* in chapter 7 of the book" is true and useful, and a single answer would
 * throw away whichever one the student actually prefers to read.
 */
export function locateReading(
  pages: readonly ReadingPage[],
  subject: ReadingSubject,
): ReadingSearch {
  if (pages.length === 0) {
    return {
      found: null,
      alternatives: [],
      reason: 'no readable pages are attached to this course yet — import the book or the slides.',
    };
  }

  const byDocument = new Map<string, Scored[]>();
  for (const page of pages) {
    const { score, why, coverage } = scorePage(page, subject);
    const list = byDocument.get(page.documentId) ?? [];
    list.push({ page, score, why, coverage });
    byDocument.set(page.documentId, list);
  }

  const spans: ReadingSpan[] = [];
  for (const list of byDocument.values()) {
    const span = spanFor(list);
    if (span !== null) spans.push(span);
  }
  spans.sort((a, b) => b.score - a.score);

  const top = spans[0];
  if (top === undefined || top.score < READING_FOUND_SCORE) {
    // The distinction worth drawing: a book that only *lists* the topic is usually a book whose
    // body is not here at all — front matter, or a contents page imported on its own — and
    // "import the rest of it" is different advice from "pick the pages yourself".
    const onlyListed = top !== undefined && top.why.some((line) => line.includes('lists it'));

    return {
      found: null,
      alternatives: spans.slice(0, 4),
      reason:
        spans.length === 0
          ? `nothing in this course's documents mentions "${subject.label}".`
          : onlyListed
            ? `"${subject.label}" only appears in a contents or index page here, never in a page ` +
              'that teaches it — the body of the book does not seem to be imported.'
            : `nothing clearly covers "${subject.label}" — the closest page is a passing mention, so ` +
              'pick the pages yourself and ATLAS will remember them.',
    };
  }

  return {
    found: top,
    alternatives: spans.slice(1, 5),
    reason: top.why.join('; '),
  };
}

/** A lecturer's file for one week is read up to this many pages for one topic, however clear the run. */
export const WEEK_FILE_MAX_SPAN = 80;

/**
 * How much of the lecturer's file for this very week is this topic's.
 *
 * `locateReading` grows a span while the pages keep naming the topic, which is right in a book and
 * wrong in a week's handout: the heading is on page 4, and pages 5–30 work the topic's examples
 * without saying its name again, so "the first three pages" was all that was offered. Nor is the
 * whole file the answer by default — a week's file can carry two topics, or the start of the next
 * week. So the file is read page by page: a page stays with this topic unless another topic of the
 * course clearly claims it (scores well for that topic, and well above this one). The span runs back
 * from the found pages to the start of the lecture (when no other topic comes before it) and on to
 * where another topic takes over; one
 * stray page in the middle is stepped over, two in a row end it.
 *
 * Pure, like the rest of this file.
 */
export function weekFileSpan(
  pages: readonly ReadingPage[],
  subject: ReadingSubject,
  others: readonly ReadingSubject[],
  found: { readonly firstPage: number; readonly lastPage: number },
  maxSpan: number = WEEK_FILE_MAX_SPAN,
): { firstPage: number; lastPage: number; stoppedBy: string | null } {
  const sorted = [...pages].sort((a, b) => a.pageNo - b.pageNo);
  const claims = new Map<number, string | null>();
  /** The other topic that clearly owns a page, or null when the page is still this topic's. */
  const claimedBy = (page: ReadingPage): string | null => {
    const known = claims.get(page.pageNo);
    if (known !== undefined) return known;
    const own = scorePage(page, subject).score;
    let best = 0;
    let who: string | null = null;
    for (const other of others) {
      const s = scorePage(page, other).score;
      if (s > best) {
        best = s;
        who = other.label;
      }
    }
    const owner = best >= READING_FOUND_SCORE && best > own * 1.5 ? who : null;
    claims.set(page.pageNo, owner);
    return owner;
  };

  // Back to the start of the lecture, but only when nothing before the heading belongs to another
  // topic: the unnamed pages after another topic's heading are that topic's working, not this one's.
  let first = found.firstPage;
  let opening = found.firstPage;
  let open = true;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const page = sorted[i]!;
    if (page.pageNo >= found.firstPage) continue;
    if (found.lastPage - page.pageNo + 1 > maxSpan || claimedBy(page) !== null) {
      open = false;
      break;
    }
    opening = page.pageNo;
  }
  if (open) first = opening;

  let last = Math.max(found.lastPage, first);
  let stoppedBy: string | null = null;
  const after = sorted.filter((p) => p.pageNo > last);
  for (let i = 0; i < after.length; i += 1) {
    const page = after[i]!;
    if (page.pageNo - first + 1 > maxSpan) break;
    const owner = claimedBy(page);
    if (owner === null) {
      last = page.pageNo;
      continue;
    }
    // One page about something else (a worked example borrowing another topic's words) is
    // stepped over; two in a row are where the other topic begins.
    const next = after[i + 1];
    if (next !== undefined && next.pageNo - first + 1 <= maxSpan && claimedBy(next) === null) continue;
    stoppedBy = owner;
    break;
  }
  return { firstPage: first, lastPage: last, stoppedBy };
}
