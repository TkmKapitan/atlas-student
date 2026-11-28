/**
 * A textbook's own structure, read from its text layer: the problems it sets, and the terms it
 * defines.
 *
 * A mathematics book is regular in a way that rules can rely on. Sections end with a heading
 * "Exercises" and a run of numbered problems — "Exercise 5.3.2. Show that…" — and
 * definitions are set as "Definition 5.4.1. A sequence is bounded if…".
 * Reading those by rule is exact where it works, costs nothing, and copies the book's words rather
 * than a model's memory of them. A book that does not follow the pattern simply yields nothing
 * here, and the caller falls back to asking a model to read the pages (exercises.ts).
 *
 * Page furniture is the main hazard: a running head ("3.2. The Completeness Property 47") sits at
 * the top of every page and would otherwise end up in the middle of an exercise that runs over.
 * It is also useful — it is how a page knows which section it is in.
 */

export interface BookPage {
  readonly pageNo: number;
  readonly text: string;
}

export interface BookExercise {
  /** "1.3.2". */
  readonly label: string;
  /** "1.3" and its title, when the book's headings gave one. */
  readonly section: string;
  readonly sectionTitle: string | null;
  readonly pageNo: number;
  /** The problem as printed, parts and all. */
  readonly text: string;
}

export interface BookDefinition {
  readonly label: string;
  /** The name it was given in brackets, or the term its sentence defines. */
  readonly term: string | null;
  readonly pageNo: number;
  readonly text: string;
}

/** "3.2. The Completeness Property 47" or "48 Chapter 3. Bounds and Order". */
const RUNNING_HEAD = /^(?:(\d{1,4})\s+chapter\s+\d+\..*|(\d+\.\d+)\.?\s+([A-Z][^\n]{2,80}?)\s+(\d{1,4}))$/i;
const SECTION_HEADING = /^(\d+\.\d+)\s+([A-Z][A-Za-z ,'’:–—-]{3,70})$/;
const CHAPTER_HEADING = /^chapter\s+\d+\b/i;
const EXERCISES_HEADING = /^(exercises|problems|alıştırmalar|problemler)\s*$/i;
const EXERCISE_START = /^(?:exercise|problem)\s+(\d+(?:\.\d+){1,3})\.?\s*(.*)$/i;
const BLOCK_END = /^(definition|theorem|lemma|proposition|corollary|example|proof|remark|exercise|axiom)\b/i;
const MAX_EXERCISE_CHARS = 1500;
const MAX_DEFINITION_CHARS = 700;

interface Line {
  readonly pageNo: number;
  readonly text: string;
}

/** Every line of the book in order, with the running heads taken out and the sections noted. */
function bookLines(pages: readonly BookPage[]): { lines: Line[]; titles: Map<string, string> } {
  const lines: Line[] = [];
  const titles = new Map<string, string>();
  for (const page of pages) {
    const raw = page.text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    raw.forEach((text, i) => {
      if (i === 0) {
        const head = RUNNING_HEAD.exec(text);
        if (head) {
          if (head[2] && head[3]) titles.set(head[2], head[3].trim());
          return;
        }
      }
      const heading = SECTION_HEADING.exec(text);
      if (heading && !titles.has(heading[1]!)) titles.set(heading[1]!, heading[2]!.trim());
      lines.push({ pageNo: page.pageNo, text });
    });
  }
  return { lines, titles };
}

/**
 * The problems the book sets, in order. Only inside an "Exercises" block, so a sentence that
 * happens to begin "Exercise 3.2.3 shows…" is not taken for a problem.
 */
export function parseBookExercises(pages: readonly BookPage[]): BookExercise[] {
  const { lines, titles } = bookLines(pages);
  const out: BookExercise[] = [];
  const seen = new Set<string>();
  let inBlock = false;
  let current: { label: string; pageNo: number; parts: string[] } | null = null;

  const close = () => {
    if (!current) return;
    const text = current.parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_EXERCISE_CHARS);
    if (text.length >= 25 && !seen.has(current.label)) {
      seen.add(current.label);
      const section = current.label.split('.').slice(0, 2).join('.');
      out.push({ label: current.label, section, sectionTitle: titles.get(section) ?? null, pageNo: current.pageNo, text });
    }
    current = null;
  };

  for (const line of lines) {
    if (EXERCISES_HEADING.test(line.text)) {
      close();
      inBlock = true;
      continue;
    }
    if (SECTION_HEADING.test(line.text) || CHAPTER_HEADING.test(line.text)) {
      close();
      inBlock = false;
      continue;
    }
    const start = inBlock ? EXERCISE_START.exec(line.text) : null;
    if (start) {
      close();
      current = { label: start[1]!, pageNo: line.pageNo, parts: [start[2] ?? ''] };
      continue;
    }
    if (current) {
      current.parts.push(line.text);
      if (current.parts.join(' ').length > MAX_EXERCISE_CHARS) close();
    }
  }
  close();
  return out;
}

/** The book's definitions, with the term each one defines. */
export function parseBookDefinitions(
  pages: readonly BookPage[],
  termOf: (sentence: string) => string | null,
): BookDefinition[] {
  const { lines } = bookLines(pages);
  const best = new Map<string, BookDefinition & { score: number }>();

  for (let i = 0; i < lines.length; i++) {
    const m = /^definition\s+(\d+(?:\.\d+){1,3}[A-Z]?)\.?\s*(?:\(([^)]{3,60})\))?\.?\s*(.*)$/i.exec(lines[i]!.text);
    if (!m) continue;
    const parts = [m[3] ?? ''];
    for (let j = i + 1; j < lines.length && parts.join(' ').length < MAX_DEFINITION_CHARS; j++) {
      const next = lines[j]!.text;
      if (BLOCK_END.test(next) || SECTION_HEADING.test(next) || EXERCISES_HEADING.test(next)) break;
      parts.push(next);
    }
    const text = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_DEFINITION_CHARS);
    // "Definition 3.2.4 implies that…" at the start of a line is a reference, not the definition.
    const states = /\b(if|provided|when|whenever|is called|is said to be)\b/i.test(text.slice(0, 260));
    const term = m[2] ? m[2].trim() : termOf(text);
    const score = (states ? 2 : 0) + (m[2] ? 1 : 0) + (term ? 1 : 0) + (/^(an?|the)\b/i.test(text) ? 1 : 0);
    const prior = best.get(m[1]!);
    if (text.length >= 20 && (!prior || score > prior.score)) {
      best.set(m[1]!, { label: m[1]!, term, pageNo: lines[i]!.pageNo, text, score });
    }
  }

  return [...best.values()]
    .filter((d) => d.score >= 3)
    .map(({ score: _score, ...d }) => d);
}

export interface BookSection {
  /** "2.2". */
  readonly number: string;
  readonly title: string;
  readonly firstPage: number;
  readonly lastPage: number;
}

const sectionOrder = (a: string, b: string): number => {
  const [a1, a2] = a.split('.').map(Number);
  const [b1, b2] = b.split('.').map(Number);
  return (a1! - b1!) || (a2! - b2!);
};

/**
 * The book's sections and the pages each spans, from its own headings and running heads — the
 * book's table of contents as the book itself lays it out, without trusting the contents page.
 */
export function bookSections(pages: readonly BookPage[]): BookSection[] {
  const found = new Map<string, { title: string; first: number; last: number }>();
  let current: string | null = null;
  const touch = (number: string, title: string | null, page: number) => {
    const s = found.get(number);
    if (s) {
      s.last = Math.max(s.last, page);
      if (!s.title && title) s.title = title;
    } else found.set(number, { title: title ?? '', first: page, last: page });
  };
  const advance = (number: string): boolean => current === null || sectionOrder(number, current) > 0;

  for (const page of pages) {
    const lines = page.text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    // The contents pages name every section; a real page starts at most one or two.
    if (lines.filter((l) => /^\d+\.\d+\.?\s+[A-Z]/.test(l)).length >= 3 || /^(?:[ivxlc]+\s+)?contents\b/i.test(lines[0] ?? '')) continue;
    const head = lines[0] ? RUNNING_HEAD.exec(lines[0]) : null;
    if (head?.[2] && head[3] && advance(head[2])) current = head[2];
    if (current) touch(current, head?.[2] === current ? head[3]!.trim() : null, page.pageNo);
    for (const line of lines.slice(head ? 1 : 0)) {
      const heading = SECTION_HEADING.exec(line);
      if (heading && advance(heading[1]!)) {
        current = heading[1]!;
        touch(current, heading[2]!.trim(), page.pageNo);
      }
    }
  }
  return [...found.entries()]
    .filter(([, s]) => s.title.length > 0)
    .sort((a, b) => sectionOrder(a[0], b[0]))
    .map(([number, s]) => ({ number, title: s.title, firstPage: s.first, lastPage: s.last }));
}

/**
 * Definitions written on the board or in the student's notes: "Definition (Supremum): …",
 * "Def. A set is bounded above if …", "Tanım: …".
 */
export function notesDefinitions(
  text: string,
  termOf: (sentence: string) => string | null,
): { term: string; text: string }[] {
  const lines = text.split(/\r\n?|\n|[\u2028\u2029]/).map((l) => l.trim());
  const out: { term: string; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:definition|def|tanım|tanim)\b\.?\s*(?:\d+(?:\.\d+)*)?\s*(?:\(([^)]{3,60})\))?\s*[:.-]?\s*(.*)$/i.exec(lines[i]!);
    if (!m) continue;
    const parts = [m[2] ?? ''];
    for (let j = i + 1; j < lines.length && j <= i + 4 && parts.join(' ').length < 500; j++) {
      const next = lines[j]!;
      if (next.length === 0 || BLOCK_END.test(next) || /^(tanım|tanim|teorem|örnek|ornek|ispat)\b/i.test(next)) break;
      parts.push(next);
    }
    const body = parts.join(' ').replace(/\$+/g, '').replace(/\s+/g, ' ').trim();
    const term = m[1]?.trim() ?? termOf(body);
    if (term && body.length >= 15) out.push({ term, text: body.slice(0, 500) });
  }
  return out;
}
