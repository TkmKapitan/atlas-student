/**
 * What a page says about the next paper — besides its date.
 *
 * Boards and announcements carry more than dates. "IMPORTANT:" over a line means that line is
 * the one the lecturer wants known. "Homework:" in front of a worked example means that is homework, which
 * is the lecturer telling the class what kind of question they set. "Quiz 2 covers sequences, not
 * series" draws the paper's edges. "Midterm: 30, Final: 50" is the grading. Each of those goes
 * somewhere different, and every one of them is worth more than anything inferred.
 *
 * Read by rules, like the date reader beside it: this runs on every page, has to be cheap and
 * repeatable, and every finding has to be able to quote the line it came from. The rules are
 * narrow on purpose. A line about an exam is only read as scope, exclusion or format when it
 * names an exam on itself or the line before — "for all x except 0" is mathematics, not a syllabus
 * — and a weight is only a weight when it is a percentage or sits in a list of them, because
 * "Quiz 1: 10 points" is not ten percent of anything.
 */

import { fold } from './routing.ts';
import { examKindOf, examLabelOf, type ExamDate } from './capture-kind.ts';

export type IntelKind = 'must_know' | 'homework' | 'scope' | 'excludes' | 'format' | 'weight' | 'cancelled';

export interface IntelExam {
  readonly kind: ExamDate['kind'];
  /** "Quiz 2", "Midterm" — matched against the course's assessments by the caller. */
  readonly label: string;
}

export interface IntelFinding {
  readonly kind: IntelKind;
  /** What it says, cleaned of its marker: the sentence a screen shows and a prompt is made from. */
  readonly text: string;
  /** The line or lines it was read from, verbatim. */
  readonly quote: string;
  readonly exam: IntelExam | null;
  /** Weeks a scope or exclusion names: "weeks 1–5", "ilk 4 hafta". */
  readonly weeks: readonly number[];
  /** Book parts it names: "2.1–2.5", "Chapter 3". */
  readonly sections: readonly string[];
  /** Subject words it names: "sequences", "series". */
  readonly phrases: readonly string[];
  /** Scope given as a limit — "up to series", "…'e kadar". */
  readonly upTo: boolean;
  readonly minutes: number | null;
  readonly questions: number | null;
  readonly weightPct: number | null;
  /** open_book, closed_book, calculator, no_calculator, formula_sheet. */
  readonly rules: readonly string[];
}

const MUST_KNOW =
  /(\bimportant\b|\bonemli\b|\bdikkat\b|\bmust know\b|\byou (should|must|need to|have to) (know|learn|memori[sz]e|remember)\b|\bbilmeniz gerek\w*|\bogrenmeniz gerek\w*|\bezberle\w*|\bsinavda (cikar|cikacak|sorulur|sorulacak|gelir|gelecek)\b|\bwill (be|appear) (asked|on the (exam|quiz|midterm|final))\b|\b(exam|quiz|sinav) (question|sorusu)\b|!{3,}|\(!\))/;
const HOMEWORK =
  /(\bh\.\s?w\b\.?|\bhw\b|\bhomework\b|\bodev\w*|\bexercise for you\b|\btry (it |this )?at home\b|\bleft as an exercise\b|\balistirma olarak\b)/;
const SCOPE =
  /\b(covers?|covering|include[sd]?|including|will be on|kapsar|kapsayacak|kapsami|konulari|konular|dahil|from (week|chapter|section)|up to|until|through|kadar|chapters?|sections?|bolum\w*|unite\w*|weeks?|hafta\w*)\b/;
const EXCLUDES =
  /\b(not included|not be included|excluded|excluding|except|will not (be )?(cover\w*|include\w*|ask\w*|on)|won'?t (be )?(cover\w*|include\w*|ask\w*|on)|is not on|are not on|haric|dahil degil|sorulmayacak|cikmayacak|disinda)\b/;
const CANCELLED =
  /\b(cancel+ed|cancel|iptal\w*|postponed|ertelen\w*|will not be held|yapilmayacak|no (quiz|class|lecture|exam))\b/;
const UP_TO = /\b(up to|until|through|kadar|dahil olmak uzere)\b/;
const MINUTES = /\b(\d{2,3})\s*(minutes|minute|mins|min|dk|dakika)\b/;
const QUESTIONS = /\b(\d{1,2})\s*(questions|question|soru)\b/;

function clean(raw: string): string {
  let s = raw
    .replace(/\$+/g, '')
    .replace(/\s+/g, ' ')
    // The trailing run found from where it starts (lookbehind), not tried from every position in it.
    .replace(/^[\s:;,.\-–—=>⟹⇒→!*()]+|(?<![\s:;,.\-–—=>⟹⇒→*(])[\s:;,.\-–—=>⟹⇒→*(]+$/g, '')
    .trim();
  // A bracket opened before the marker was cut off: "(Q is a field …)." loses its "(". Counted once.
  let open = 0;
  let close = 0;
  for (const ch of s) {
    if (ch === '(') open += 1;
    else if (ch === ')') close += 1;
  }
  while (s.endsWith(')') && open < close) {
    s = s.slice(0, -1);
    close -= 1;
    let end = s.length;
    while (end > 0 && (s[end - 1] === '.' || /\s/.test(s[end - 1]!))) end -= 1;
    s = s.slice(0, end);
  }
  return s;
}

/**
 * Exam words with their Turkish endings: "vizede", "quizde", "sınavda", "finale". The shared
 * `EXAM_WORD` matches whole words only; a board writes "Vizede seriler hariç".
 */
const EXAM_ANY = /\b(quiz\w*|kisa sinav\w*|midterm\w*|mid-term\w*|vize\w*|ara sinav\w*|final(?!ly)\w*|butunleme\w*|make-?up|exams?|examination|sinav\w*)\b/;
const normalise = (folded: string): string =>
  folded.replace(/\b(quiz|vize|final(?!ly)|midterm|sinav|butunleme)\w*/g, '$1');

/** A date with its year, or with its month's name: what makes a line about when, not what. */
const HAS_DATE =
  /\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ocak|subat|mart|nisan|mayis|haziran|temmuz|agustos|eylul|ekim|kasim|aralik)\w*\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.?\s+\d{1,2}\b/;

/** The weeks a line names: "weeks 1-5", "week 3", "3. hafta", "ilk 4 hafta", "first 4 weeks". */
export function weeksIn(line: string): number[] {
  // Spaces collapsed first: runs of them between optional parts made the second pattern quadratic.
  const folded = line.replace(/\s+/g, ' ');
  const out = new Set<number>();
  const range = (a: number, b: number) => {
    if (a < 1 || b > 20 || b < a) return;
    for (let w = a; w <= b; w++) out.add(w);
  };
  for (const m of folded.matchAll(/\b(?:weeks?|haftalar?)\s*(\d{1,2})(?:\s*(?:-|–|to|through|ile|ve|and)\s*(\d{1,2}))?/g)) {
    range(Number(m[1]), Number(m[2] ?? m[1]));
  }
  for (const m of folded.matchAll(/\b(\d{1,2}) ?\.? ?(?:-|–)? ?(?:(\d{1,2}) ?\.? ?)?hafta/g)) {
    range(Number(m[1]), Number(m[2] ?? m[1]));
  }
  for (const m of folded.matchAll(/\b(?:first|ilk)\s+(\d{1,2})\s+(?:weeks|hafta)/g)) range(1, Number(m[1]));
  return [...out].sort((a, b) => a - b);
}

/** Book parts a line names: "sections 2.1-2.5", "chapter 3", "bolum 2". */
export function sectionsIn(folded: string): string[] {
  const out: string[] = [];
  for (const m of folded.matchAll(/\b(?:sections?|chapters?|bolum\w*|unite\w*|ch\.|sec\.)\s*(\d+(?:\.\d+)*(?:\s*(?:-|–|to|ve|and|,)\s*\d+(?:\.\d+)*)*)/g)) {
    out.push(m[1]!.replace(/\s+/g, ''));
  }
  // A bare range of section numbers is a scope on its own: "2.1-2.5".
  const starts = new Set(out.flatMap((s) => s.split(/[-–,]|to|ve|and/)));
  for (const m of folded.matchAll(/\b(\d+\.\d+)\s*(?:-|–)\s*(\d+\.\d+)\b/g)) {
    if (out.length >= 20) break;
    if (starts.has(m[1]!)) continue;
    starts.add(m[1]!);
    out.push(`${m[1]}-${m[2]}`);
  }
  return out.slice(0, 20);
}

/** The subject words of a scope list: what follows the scope verb, split on commas and "and". */
function phrasesAfter(folded: string, marker: RegExp, before = false): string[] {
  const m = marker.exec(folded);
  if (!m) return [];
  const rest = before ? folded.slice(0, m.index) : folded.slice(m.index + m[0].length);
  return rest
    .replace(new RegExp(EXAM_ANY.source, 'g'), ' ')
    .replace(/\b(the|a|an|and|ve|ile|of|on|in|will|be|is|are|which|that|da|de|konu\w*|topics?|material|from|up to|until|through|kadar|weeks?|hafta\w*|sections?|chapters?|bolum\w*|\d+(\.\d+)*)\b/g, ' ')
    .split(/[,;/]|\bor\b|\bveya\b|\band\b|\s-\s/)
    .map((p) => p.replace(/[^a-z0-9' -]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((p) => p.length >= 4 && p.length <= 60 && !NOT_A_SUBJECT.test(p))
    .slice(0, 8);
}

/** A scope's "will be on Wednesday" names a day, not a subject. */
const NOT_A_SUBJECT =
  /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|pazartesi|sali|carsamba|persembe|cuma|cumartesi|pazar|today|tomorrow|next week|this week|bugun|yarin|room|classroom|amfi|derslik|class|lesson|ders)\b/;

function examOn(folded: string, context: string): IntelExam | null {
  const own = EXAM_ANY.test(folded) ? folded : EXAM_ANY.test(context) ? context : null;
  if (own === null) return null;
  const kind = examKindOf(own);
  return { kind, label: examLabelOf(own, kind) };
}

const base = (kind: IntelKind, text: string, quote: string, exam: IntelExam | null): IntelFinding => ({
  kind,
  text,
  quote: quote.slice(0, 300),
  exam,
  weeks: [],
  sections: [],
  phrases: [],
  upTo: false,
  minutes: null,
  questions: null,
  weightPct: null,
  rules: [],
});

/**
 * Whether a line marked as homework says something that can be set as a question.
 *
 * A slide titled "Exercises 3.2" and marked as homework is homework — but its line
 * is a reference, not a statement, and "Prove: Exercises 3.2" is not a question anyone can answer.
 * Neither are scraps of handwriting ("this one!!"). A statement needs a relation written
 * out (=, <, ∈, …) with words around it, or a sentence's worth of words.
 */
export function isStatement(statement: string): boolean {
  const text = statement.trim();
  if (/^(exercises?|examples?|problems?|questions?|sorular?|ornek\w*|örnek\w*|alistirma\w*|alıştırma\w*|section|chapter|homework|hw)\b[\s\d.:,-]*$/i.test(text)) return false;
  const words = (text.match(/\p{L}{2,}/gu) ?? []).filter((w) => !/^(exercises?|examples?|homework)$/i.test(w));
  const relation = /[=<>≤≥≠∈⊂⊆→⇒]/.test(text);
  return words.length >= 5 || (relation && words.length >= 1);
}

/**
 * Whether a "must know" line names something to know: "Taylor series" does; "Homework" and
 * "this example is homework" are only the word for homework.
 */
export function namesSomething(text: string): boolean {
  const words = (text.match(/\p{L}{3,}/gu) ?? []).filter(
    (w) => !/^(homework|examples?|exercises?|questions?|sorular?|odev\w*|ödev\w*|ornek\w*|örnek\w*|the|and|this|that)$/i.test(w),
  );
  return words.length >= 2;
}

/** A claim stated as a homework is a thing to prove; a question is kept as it is. */
function asPrompt(statement: string): string {
  const folded = fold(statement);
  if (/\b(prove|show|find|compute|calculate|evaluate|determine|decide|give|explain|verify|solve|kanitla|goster|bul|hesapla|coz)\w*\b/.test(folded)) {
    return statement;
  }
  return `Prove: ${statement}`;
}

/**
 * Everything a page says about its course's exams, line by line. Dates are left to
 * `findExamDates`; a line that carries a date is about the date.
 */
export function findExamIntel(text: string): IntelFinding[] {
  const lines = text.split(/\r?\n/);
  const out: IntelFinding[] = [];
  const seen = new Set<string>();
  const push = (f: IntelFinding) => {
    const key = `${f.kind}|${fold(f.text).replace(/[^a-z0-9]+/g, ' ').trim()}`;
    if (f.text.length < 4 || seen.has(key)) return;
    seen.add(key);
    out.push(f);
  };
  const neighbour = (i: number, step: 1 | -1): { line: string; index: number } | null => {
    for (let j = i + step; j >= 0 && j < lines.length && Math.abs(j - i) <= 2; j += step) {
      const candidate = clean(lines[j] ?? '');
      if (candidate.length >= 6) return { line: lines[j]!.trim(), index: j };
    }
    return null;
  };

  // A list of grades, "Midterm: 30 · Final: 50", is read as one: two or more make it a list.
  const weightPairs: { label: string; kind: ExamDate['kind']; pct: number; line: string; percent: boolean }[] = [];

  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (line.length === 0) return;
    const folded = normalise(fold(line).replace(/\s+/g, ' '));
    const context = `${i > 0 ? normalise(fold(lines[i - 1]!).replace(/\s+/g, ' ')) : ''} ${folded}`;
    const hasDate = HAS_DATE.test(folded);
    const exam = examOn(folded, context);

    // Grading: "Midterm: 30", "Quiz %20", "Final (50%)".
    if (!hasDate) {
      for (const m of folded.matchAll(/\b(quiz(?:zes)?|kisa sinav\w*|midterm|mid-term|vize|ara sinav\w*|final|homework|odev\w*|project|proje)(?:\s*(\d)(?!\d))?\s*(?:[:=(-]\s*)?(%)?\s*(\d{1,3})\s*(%)?(?![\d./:])(?!\s*(?:points?|pts|puan))/g)) {
        const pct = Number(m[4]);
        if (pct < 1 || pct > 100) continue;
        const word = m[1]!;
        const kind = examKindOf(word);
        const name = /^(homework|odev)/.test(word) ? 'Homework' : /^(project|proje)/.test(word) ? 'Project' : examLabelOf(word, kind);
        const label = m[2] ? `${name} ${m[2]}` : name;
        const percent = m[3] !== undefined || m[5] !== undefined;
        // "quiz 1" is a name, not a weight: a bare number needs a colon or a percent sign.
        if (!percent && !/[:=(]/.test(folded.slice(m.index ?? 0, (m.index ?? 0) + m[0].length))) continue;
        weightPairs.push({ label, kind, pct, line, percent });
      }
    }

    if (CANCELLED.test(folded) && exam && !hasDate) {
      push({ ...base('cancelled', clean(line), line, exam) });
      return;
    }

    if (HOMEWORK.test(folded)) {
      let statement = clean(line.replace(/\bh\.\s?w\b\.?|\bhw\b|homework|ödev\w*|odev\w*/gi, ' '));
      let quote = line;
      if (statement.replace(/[^a-zA-Z0-9]/g, '').length < 10) {
        const prev = neighbour(i, -1);
        if (prev) {
          statement = clean(`${clean(prev.line)} ${statement}`);
          quote = `${prev.line}\n${line}`;
        }
      }
      statement = statement.replace(/^(example|ex|ornek)\s*\d*\s*[:.]\s*/i, '').trim();
      if (statement.replace(/[^a-zA-Z0-9]/g, '').length >= 8 && isStatement(statement)) {
        push({ ...base('homework', asPrompt(statement), quote, exam) });
        return;
      }
    }

    const excluded = exam ? EXCLUDES.exec(folded) : null;
    if (exam && excluded) {
      const before = folded.slice(0, excluded.index);
      const after = folded.slice(excluded.index + excluded[0].length);
      // Turkish names what is left out first: "seriler hariç". English names it after ("except
      // series") — or before, in the passive ("series will not be on the midterm").
      const turkish = /\b(haric|dahil degil|disinda|sorulmayacak|cikmayacak)\b/.test(excluded[0]);
      const afterPhrases = turkish ? [] : phrasesAfter(after, /^/);
      const part = turkish || afterPhrases.length === 0 ? before : after;
      // "Quiz 2 covers weeks 2–3 except compactness": what comes before the exception is a scope.
      if (!turkish && afterPhrases.length > 0 && SCOPE.test(before)) {
        push({
          ...base('scope', clean(raw.slice(0, Math.max(0, raw.toLowerCase().indexOf(excluded[0].split(' ')[0]!)))) || clean(line), line, exam),
          weeks: weeksIn(before),
          sections: sectionsIn(before),
          phrases: phrasesAfter(before, SCOPE),
          upTo: UP_TO.test(before),
        });
      }
      push({
        ...base('excludes', clean(line), line, exam),
        weeks: weeksIn(part),
        sections: sectionsIn(part),
        phrases: turkish || afterPhrases.length === 0 ? phrasesAfter(before, /$/, true) : afterPhrases,
      });
      return;
    }

    if (exam && !hasDate && SCOPE.test(folded)) {
      const weeks = weeksIn(folded);
      const sections = sectionsIn(folded);
      // Turkish puts the subject first: "dizilere kadar", "serileri kapsar"; "konuları:" lists after.
      const before = /\b(kadar|dahil|kapsar|kapsayacak)\b/.test(folded) && !/\b(konulari|covers?|include\w*|up to|until)\b/.test(folded);
      const phrases = phrasesAfter(folded, before ? /\b(kadar|dahil|kapsar|kapsayacak)\b/ : SCOPE, before);
      if (weeks.length > 0 || sections.length > 0 || phrases.length > 0) {
        push({ ...base('scope', clean(line), line, exam), weeks, sections, phrases, upTo: UP_TO.test(folded) });
        return;
      }
    }

    if (exam && (MINUTES.test(folded) || QUESTIONS.test(folded) || /\b(open book|closed book|acik kitap|kapali kitap|calculators?|hesap makinesi|formula sheet|formul kagidi|cheat sheet)\b/.test(folded))) {
      const minutes = MINUTES.exec(folded);
      const questions = QUESTIONS.exec(folded);
      const rules: string[] = [];
      if (/\b(open book|acik kitap)\b/.test(folded)) rules.push('open_book');
      if (/\b(closed book|kapali kitap)\b/.test(folded)) rules.push('closed_book');
      if (/\b(calculators?|hesap makinesi)\b/.test(folded)) {
        rules.push(/\b(no|not|without|yasak\w*|kullanilamaz|kullanilmayacak|izin verilmez)\b/.test(folded) ? 'no_calculator' : 'calculator');
      }
      if (/\b(formula sheet|formul kagidi|cheat sheet)\b/.test(folded)) rules.push('formula_sheet');
      const m = minutes ? Number(minutes[1]) : null;
      push({
        ...base('format', clean(line), line, exam),
        minutes: m !== null && m >= 10 && m <= 300 ? m : null,
        questions: questions ? Number(questions[1]) : null,
        rules,
      });
      return;
    }

    if (MUST_KNOW.test(folded) && !hasDate) {
      let statement = clean(
        line.replace(/important|önemli|onemli|dikkat|must know|!{2,}|\(!\)|sınavda (çıkar|çıkacak|sorulur|sorulacak|gelir|gelecek)|sinavda \w+/gi, ' '),
      );
      let quote = line;
      if (statement.replace(/[^a-zA-Z0-9]/g, '').length < 8) {
        const next = neighbour(i, 1);
        if (next) {
          statement = clean(next.line);
          quote = `${line}\n${next.line}`;
        }
      }
      if (statement.replace(/[^a-zA-Z0-9]/g, '').length >= 8 && namesSomething(statement)) push({ ...base('must_know', statement, quote, exam) });
    }
  });

  const percentList = weightPairs.filter((p) => p.percent);
  const colonList = weightPairs.filter((p) => !p.percent);
  for (const pair of [...percentList, ...(colonList.length >= 2 ? colonList : [])]) {
    push({ ...base('weight', `${pair.label}: ${pair.pct}%`, pair.line, { kind: pair.kind, label: pair.label }), weightPct: pair.pct });
  }

  return out;
}
