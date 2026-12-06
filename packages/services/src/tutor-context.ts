/**
 * What the page in front of the student leans on from the pages before it.
 *
 * Notes and books build on themselves: "Example 2. For the matrix A of Example 1, solve Ax = b" is
 * a whole exercise to a reader who turned the pages, and half of one to a tutor shown page 8 alone.
 * So before the tutor is asked, the pages before the open one are searched for:
 *
 *   - the numbered items the page or the question names but that do not begin on this page —
 *     Example 1, Theorem 2.3, Definition 4, Örnek 1, Teorem 2… — each taken from its heading to
 *     the next heading (running onto the page after when it is cut by the page end);
 *   - the letters used as objects on this page (A in "Ax = b", A^T, M_1) that the page never sets,
 *     each taken from the nearest earlier line that sets it ("A = …", "Let A be …").
 *
 * Read backwards from the page, at most forty pages, so the nearest earlier one wins. When neither
 * finds anything, the end of the page before is given, since a page often continues the last.
 * Pure: the caller hands in a page reader, so this can be tested without a database.
 */

export type PageReader = (pageNo: number) => string | null;

export interface EarlierPiece {
  /** What it is, as the tutor is told: "Example 1", "A", or "the page before". */
  readonly label: string;
  readonly page: number;
  readonly text: string;
}

const KINDS = 'Example|Exercise|Theorem|Definition|Lemma|Corollary|Proposition|Problem|Question|Remark|Örnek|Alıştırma|Teorem|Tanım|Önerme|Sonuç|Soru';
/** A named item anywhere: "of Example 1", "Teorem 2.3'te". */
const ITEM = new RegExp(String.raw`(?<![\p{L}\p{N}])(${KINDS})\s+(\d{1,3}(?:\.\d{1,3}){0,3})(?!\.?\d)`, 'giu');
/** What may stand before a heading at the start of its line: spaces, Markdown marks, \textbf{. */
const LEAD = String.raw`(?:^|\n)[ \t>*#$\\{}()]*(?:\\(?:textbf|emph|textit)\{)?`;
/** Any item's heading. Where one item ends and the next begins. */
const ANY_HEADING = new RegExp(String.raw`${LEAD}(?:${KINDS})\s+\d`, 'giu');
/** A capital used as an object: A in "Ax", "A x", "A =", "A^T", "A_1", "A(", "A[". */
const OBJECT = new RegExp(String.raw`(?<![\p{L}\p{N}\\])([A-Z])(?=\s*(?:([a-z])(?![a-z])|[=^_\[(|]))`, 'gu');
/** Two-letter words a capital and a lower-case letter make, in English and Turkish: not a letter times a variable. */
const WORDS = new Set(['If', 'In', 'Is', 'It', 'At', 'As', 'An', 'On', 'Or', 'Of', 'By', 'Be', 'Do', 'Go', 'No', 'So', 'To', 'Up', 'We', 'Me', 'My', 'He', 'Bu', 'Ve', 'De', 'Da', 'Ya', 'Ne', 'Ki', 'Mi', 'Mu', 'Ol', 'Al', 'Ek']);

const LOOK_BACK = 40;
const ITEM_CHARS = 1_800;
const SYMBOL_CHARS = 700;
const BEFORE_CHARS = 1_500;
const TOTAL_CHARS = 6_000;
const MAX_ITEMS = 4;
const MAX_SYMBOLS = 4;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
const canonical = (kind: string, number: string): string => `${kind.charAt(0).toUpperCase()}${kind.slice(1).toLowerCase()} ${number}`;

function headingOf(kind: string, number: string): RegExp {
  return new RegExp(String.raw`${LEAD}${escape(kind)}\s+${escape(number)}(?!\.?\d)`, 'iu');
}

/** The items named in the question or on the page that do not begin on the page itself. */
export function namedElsewhere(question: string, here: string): { kind: string; number: string }[] {
  const out = new Map<string, { kind: string; number: string }>();
  for (const source of [question, here]) {
    for (const m of source.matchAll(ITEM)) {
      const kind = m[1] ?? '';
      const number = m[2] ?? '';
      const key = canonical(kind, number);
      if (out.has(key) || headingOf(kind, number).test(here)) continue;
      out.set(key, { kind, number });
    }
  }
  return [...out.values()].slice(0, MAX_ITEMS);
}

/** Capital letters used as objects on the page or in the question that the page never sets. */
export function unsetLetters(question: string, here: string): string[] {
  const used = new Set<string>();
  for (const source of [question, here]) {
    for (const m of source.matchAll(OBJECT)) {
      // "Ax" is a matrix times a vector; "If", "In", "Bu" are words.
      if (m[2] !== undefined && WORDS.has(`${m[1]}${m[2]}`)) continue;
      used.add(m[1]!);
    }
  }
  return [...used].filter((letter) => letterDefinition(here, letter) === null).slice(0, MAX_SYMBOLS);
}

/** Where a text sets a letter: "A = (…", "A := …", "A = \begin{…", "Let A be …". */
function letterDefinition(text: string, letter: string): number | null {
  const l = escape(letter);
  const patterns = [
    new RegExp(String.raw`(?<![\p{L}\p{N}\\])${l}\s*:?=\s*(?:\\begin|\\left|\[|\(|\{|-?\d)`, 'u'),
    new RegExp(String.raw`(?:Let|let|Consider|consider|Define|define|Given|given)\s+(?:the\s+\w+\s+)?\$?${l}(?![\p{L}\p{N}])`, 'u'),
  ];
  for (const p of patterns) {
    const m = p.exec(text);
    if (m) return m.index;
  }
  return null;
}

function firstHeadingAfterStart(text: string): number {
  for (const m of text.matchAll(ANY_HEADING)) if (m.index > 0) return m.index;
  return -1;
}

/** From a heading to the next heading, running onto the next page when the page ends first. */
function itemText(read: PageReader, page: number, text: string, from: number): string {
  const rest = text.slice(from).replace(/^\n/, '');
  const next = firstHeadingAfterStart(rest);
  if (next !== -1) return rest.slice(0, next).trim().slice(0, ITEM_CHARS);
  let out = rest.trim();
  if (out.length < ITEM_CHARS) {
    const after = read(page + 1) ?? '';
    let cut = after.length;
    for (const m of after.matchAll(ANY_HEADING)) {
      cut = m.index;
      break;
    }
    out = `${out}\n${after.slice(0, cut).trim()}`.trim();
  }
  return out.slice(0, ITEM_CHARS);
}

/** What the open page leans on from the pages before it; empty on the first page. */
export function earlierContext(read: PageReader, pageNo: number, here: string, question: string): EarlierPiece[] {
  if (!Number.isFinite(pageNo) || pageNo <= 1) return [];
  const pieces: EarlierPiece[] = [];
  let budget = TOTAL_CHARS;
  const cache = new Map<number, string | null>();
  const page = (n: number): string | null => {
    if (!cache.has(n)) cache.set(n, read(n));
    return cache.get(n) ?? null;
  };
  const add = (piece: EarlierPiece): void => {
    if (budget <= 0 || piece.text.length === 0) return;
    const text = piece.text.slice(0, budget);
    budget -= text.length;
    pieces.push({ ...piece, text });
  };
  const floor = Math.max(1, pageNo - LOOK_BACK);

  for (const item of namedElsewhere(question, here)) {
    const heading = headingOf(item.kind, item.number);
    for (let p = pageNo - 1; p >= floor; p--) {
      const text = page(p);
      if (!text) continue;
      const m = heading.exec(text);
      if (!m) continue;
      add({ label: canonical(item.kind, item.number), page: p, text: itemText(page, p, text, m.index) });
      break;
    }
  }

  for (const letter of unsetLetters(question, here)) {
    for (let p = pageNo - 1; p >= floor; p--) {
      const text = page(p);
      if (!text) continue;
      const at = letterDefinition(text, letter);
      if (at === null) continue;
      // From the start of its line to a few lines on: a matrix takes several.
      const start = text.lastIndexOf('\n', at) + 1;
      const piece = text.slice(start, start + SYMBOL_CHARS).trim();
      // Already given inside an item found above: not twice.
      if (!pieces.some((x) => x.page === p && x.text.includes(text.slice(at, at + 40)))) add({ label: letter, page: p, text: piece });
      break;
    }
  }

  if (pieces.length === 0) {
    const before = page(pageNo - 1);
    if (before) add({ label: 'the page before', page: pageNo - 1, text: before.slice(-BEFORE_CHARS).trim() });
  }
  return pieces;
}
