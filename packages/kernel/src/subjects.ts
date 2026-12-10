/**
 * What a course is about, in words a public catalogue would recognise.
 *
 * Discovery has one hard problem and it is not fetching. It is this: the student's course is
 * described in their university's vocabulary, and everything worth finding is indexed in somebody
 * else's. A syllabus row reading `Süreklilik: Düzgün süreklilik` and an MIT lecture note titled
 * `Uniform continuity` are the same subject, and nothing in either string says so.
 *
 * So this turns a course into two things, and neither of them touches the network:
 *
 *   **A subject** — one of a closed, small set. It decides which shelves are worth looking at at
 *   all: a mathematics course has no business pulling the medicine catalogue, and guessing wrong
 *   is much more expensive than guessing narrowly, because a feed of irrelevant material is a
 *   feed the student stops opening.
 *
 *   **Search terms** — the specific phrases a librarian would actually type. Built from the weekly
 *   topics rather than the course title, because "Analiz I" finds nothing and "Heine-Borel
 *   Theorem" finds exactly one thing.
 *
 * And it scores what comes back, which is the part that has to be defensible. A student is
 * entitled to ask why a video is in their feed, and the answer has to be better than "a model
 * thought so" (§63) — so a match is a list of the phrases from their own syllabus that appeared in
 * the result, and the screen can print them.
 *
 * The Turkish glossary is deliberately short. DEÜ publishes its information package in English, so
 * topics usually arrive in English already; what stays Turkish is the course's own name and
 * anything the student typed themselves. Translating those few is worth ninety lines. Translating
 * a language is not, and pretending otherwise would put a machine translation between the student
 * and the reason a result is on screen.
 */

import { fold } from './routing.ts';

export type Subject =
  | 'mathematics'
  | 'computer-science'
  | 'physics'
  | 'chemistry'
  | 'biology'
  | 'engineering'
  | 'economics'
  | 'humanities';

export const SUBJECTS: readonly Subject[] = [
  'mathematics',
  'computer-science',
  'physics',
  'chemistry',
  'biology',
  'engineering',
  'economics',
  'humanities',
];

/**
 * Course code prefixes, which are the strongest signal available and cost nothing.
 *
 * A department sets its own prefix and then uses it for forty years. `MATH 2001` is a mathematics
 * course whatever its title says, so this is checked before any word in the title.
 */
const CODE_PREFIX: Readonly<Record<string, Subject>> = {
  math: 'mathematics',
  mat: 'mathematics',
  ist: 'mathematics',
  stat: 'mathematics',
  cme: 'computer-science',
  cse: 'computer-science',
  ceng: 'computer-science',
  comp: 'computer-science',
  bil: 'computer-science',
  phy: 'physics',
  fiz: 'physics',
  chem: 'chemistry',
  kim: 'chemistry',
  bio: 'biology',
  biy: 'biology',
  eee: 'engineering',
  eem: 'engineering',
  elk: 'engineering',
  mak: 'engineering',
  end: 'engineering',
  ins: 'engineering',
  cev: 'engineering',
  mmr: 'engineering',
  eco: 'economics',
  econ: 'economics',
  ikt: 'economics',
  isl: 'economics',
  muh: 'economics',
};

/** Title words, checked only when the code says nothing. Folded, so `FİZİK` matches `fizik`. */
const TITLE_WORD: readonly (readonly [string, Subject])[] = [
  ['analiz', 'mathematics'],
  ['analysis', 'mathematics'],
  ['calculus', 'mathematics'],
  ['matematik', 'mathematics'],
  ['mathematic', 'mathematics'],
  ['cebir', 'mathematics'],
  ['algebra', 'mathematics'],
  ['geometri', 'mathematics'],
  ['geometry', 'mathematics'],
  ['istatistik', 'mathematics'],
  ['statistic', 'mathematics'],
  ['olasilik', 'mathematics'],
  ['probability', 'mathematics'],
  ['topoloji', 'mathematics'],
  ['topology', 'mathematics'],
  ['diferansiyel', 'mathematics'],
  ['differential', 'mathematics'],
  ['programlama', 'computer-science'],
  ['programming', 'computer-science'],
  ['algoritma', 'computer-science'],
  ['algorithm', 'computer-science'],
  ['veri yapilari', 'computer-science'],
  ['data structure', 'computer-science'],
  ['bilgisayar', 'computer-science'],
  ['computer', 'computer-science'],
  ['yazilim', 'computer-science'],
  ['software', 'computer-science'],
  ['veritabani', 'computer-science'],
  ['database', 'computer-science'],
  ['isletim sistem', 'computer-science'],
  ['operating system', 'computer-science'],
  ['yapay zeka', 'computer-science'],
  ['fizik', 'physics'],
  ['physic', 'physics'],
  ['mekanik', 'physics'],
  ['mechanic', 'physics'],
  ['termodinamik', 'physics'],
  ['thermodynamic', 'physics'],
  ['elektromanyetik', 'physics'],
  ['electromagnet', 'physics'],
  ['optik', 'physics'],
  ['kimya', 'chemistry'],
  ['chemistry', 'chemistry'],
  ['organik', 'chemistry'],
  ['biyoloji', 'biology'],
  ['biology', 'biology'],
  ['genetik', 'biology'],
  ['anatomi', 'biology'],
  ['muhendislik', 'engineering'],
  ['engineering', 'engineering'],
  ['devre', 'engineering'],
  ['circuit', 'engineering'],
  ['malzeme', 'engineering'],
  ['material', 'engineering'],
  ['iktisat', 'economics'],
  ['ekonomi', 'economics'],
  ['economic', 'economics'],
  ['isletme', 'economics'],
  ['muhasebe', 'economics'],
  ['accounting', 'economics'],
  ['finans', 'economics'],
  ['tarih', 'humanities'],
  ['history', 'humanities'],
  ['felsefe', 'humanities'],
  ['philosophy', 'humanities'],
  ['edebiyat', 'humanities'],
  ['literature', 'humanities'],
  // Fields with no shelf of their own go on the nearest one: health and life sciences on biology,
  // teaching and the social sciences on humanities. Checked last, so "Matematik Eğitimi" stays
  // mathematics and "Sağlık Ekonomisi" economics. Without these a medicine or teaching course
  // matched nothing and fell back to the mathematics shelf.
  ['fizyoloji', 'biology'],
  ['physiolog', 'biology'],
  ['anatomy', 'biology'],
  ['histoloji', 'biology'],
  ['histolog', 'biology'],
  ['patoloji', 'biology'],
  ['patholog', 'biology'],
  ['farmakoloji', 'biology'],
  ['pharmacolog', 'biology'],
  ['eczacilik', 'biology'],
  ['pharmacy', 'biology'],
  ['hemsirelik', 'biology'],
  ['nursing', 'biology'],
  ['ebelik', 'biology'],
  ['midwifery', 'biology'],
  ['tibbi', 'biology'],
  ['medicine', 'biology'],
  ['medical', 'biology'],
  ['klinik', 'biology'],
  ['clinical', 'biology'],
  ['saglik', 'biology'],
  ['health', 'biology'],
  ['beslenme', 'biology'],
  ['nutrition', 'biology'],
  ['fizyoterapi', 'biology'],
  ['physiotherap', 'biology'],
  ['dis hekimligi', 'biology'],
  ['dentist', 'biology'],
  ['veteriner', 'biology'],
  ['veterinar', 'biology'],
  ['genetic', 'biology'],
  ['ekoloji', 'biology'],
  ['ecolog', 'biology'],
  ['zooloji', 'biology'],
  ['zoolog', 'biology'],
  ['botanik', 'biology'],
  ['botany', 'biology'],
  ['ziraat', 'biology'],
  ['agricultur', 'biology'],
  ['mimar', 'engineering'],
  ['architect', 'engineering'],
  ['insaat', 'engineering'],
  ['elektronik', 'engineering'],
  ['electronic', 'engineering'],
  ['akiskanlar', 'engineering'],
  ['fluid', 'engineering'],
  ['pazarlama', 'economics'],
  ['marketing', 'economics'],
  ['business', 'economics'],
  ['finance', 'economics'],
  ['yonetim', 'economics'],
  ['management', 'economics'],
  ['egitim', 'humanities'],
  ['education', 'humanities'],
  ['ogretmen', 'humanities'],
  ['teaching', 'humanities'],
  ['ogretim', 'humanities'],
  ['pedagog', 'humanities'],
  ['okul oncesi', 'humanities'],
  ['preschool', 'humanities'],
  ['cocuk gelisimi', 'humanities'],
  ['child development', 'humanities'],
  ['rehberlik', 'humanities'],
  ['counsel', 'humanities'],
  ['psikoloji', 'humanities'],
  ['psycholog', 'humanities'],
  ['sosyoloji', 'humanities'],
  ['sociolog', 'humanities'],
  ['hukuk', 'humanities'],
  ['legal', 'humanities'],
  ['siyaset', 'humanities'],
  ['politic', 'humanities'],
  ['uluslararasi iliskiler', 'humanities'],
  ['international relations', 'humanities'],
  ['ilahiyat', 'humanities'],
  ['theolog', 'humanities'],
  ['arkeoloji', 'humanities'],
  ['archaeolog', 'humanities'],
  ['cografya', 'humanities'],
  ['geograph', 'humanities'],
  ['dilbilim', 'humanities'],
  ['linguist', 'humanities'],
  ['muzik', 'humanities'],
  ['music', 'humanities'],
  ['sanat', 'humanities'],
];

export interface SubjectGuess {
  readonly subject: Subject;
  /** In the student's words, because the shelf a feed is drawn from is a thing worth checking. */
  readonly why: string;
  /** False when nothing matched and the answer is a default rather than a reading of the course. */
  readonly certain: boolean;
}

/**
 * Which shelf this course belongs on.
 *
 * Falls back to mathematics *without* claiming certainty, rather than inventing an "unknown"
 * subject: every provider needs some shelf to look at, and a feed drawn from a guessed one is more
 * useful than an empty feed — as long as it says it was a guess, which `certain` does.
 */
export function guessSubject(code: string | null, title: string): SubjectGuess {
  const prefix = /^([A-Za-zÇĞİÖŞÜçğıöşü]{2,6})/.exec((code ?? '').trim());
  if (prefix) {
    const found = CODE_PREFIX[fold(prefix[1] ?? '')];
    if (found !== undefined) {
      return { subject: found, why: `its code starts with ${(prefix[1] ?? '').toUpperCase()}`, certain: true };
    }
  }

  const folded = fold(title);
  for (const [word, subject] of TITLE_WORD) {
    if (folded.includes(word)) {
      return { subject, why: `its title says "${word}"`, certain: true };
    }
  }

  return { subject: 'mathematics', why: 'nothing in its code or title said', certain: false };
}

// --- search terms -------------------------------------------------------------------

/**
 * Turkish academic words worth translating, and nothing else.
 *
 * Only single words, and only ones whose English equivalent is what a catalogue indexes. Notably
 * absent: anything ambiguous. `limit` is `limit` in both languages and needs no entry; `alan`
 * means field, area and space depending on the sentence, and guessing would be worse than leaving
 * the Turkish word in the query, where it simply fails to match rather than matching the wrong
 * thing.
 */
const GLOSSARY: Readonly<Record<string, string>> = {
  analiz: 'analysis',
  matematik: 'mathematics',
  cebir: 'algebra',
  geometri: 'geometry',
  topoloji: 'topology',
  istatistik: 'statistics',
  olasilik: 'probability',
  turev: 'derivative',
  sureklilik: 'continuity',
  surekli: 'continuous',
  duzgun: 'uniform',
  dizi: 'sequence',
  diziler: 'sequences',
  seri: 'series',
  seriler: 'series',
  yakinsaklik: 'convergence',
  iraksak: 'divergent',
  teorem: 'theorem',
  ispat: 'proof',
  kanit: 'proof',
  fonksiyon: 'function',
  fonksiyonlar: 'functions',
  kume: 'set',
  kumeler: 'sets',
  bagintilar: 'relations',
  tikiz: 'compact',
  tikizlik: 'compactness',
  kapali: 'closed',
  reel: 'real',
  gercel: 'real',
  sayilar: 'numbers',
  vektor: 'vector',
  matris: 'matrix',
  matrisler: 'matrices',
  ozdeger: 'eigenvalue',
  denklem: 'equation',
  denklemler: 'equations',
  diferansiyel: 'differential',
  esitsizlik: 'inequality',
  polinom: 'polynomial',
  egri: 'curve',
  yuzey: 'surface',
  hacim: 'volume',
  fizik: 'physics',
  mekanik: 'mechanics',
  kuvvet: 'force',
  hareket: 'motion',
  enerji: 'energy',
  dalga: 'wave',
  elektrik: 'electricity',
  manyetik: 'magnetic',
  termodinamik: 'thermodynamics',
  optik: 'optics',
  kimya: 'chemistry',
  molekul: 'molecule',
  tepkime: 'reaction',
  cozelti: 'solution',
  asit: 'acid',
  organik: 'organic',
  biyoloji: 'biology',
  hucre: 'cell',
  genetik: 'genetics',
  evrim: 'evolution',
  algoritma: 'algorithm',
  algoritmalar: 'algorithms',
  programlama: 'programming',
  yazilim: 'software',
  veritabani: 'database',
  veri: 'data',
  yapilari: 'structures',
  agac: 'tree',
  graf: 'graph',
  siralama: 'sorting',
  ozyineleme: 'recursion',
  karmasiklik: 'complexity',
  isletim: 'operating',
  sistemler: 'systems',
  derleyici: 'compiler',
  devre: 'circuit',
  devreler: 'circuits',
  sinyal: 'signal',
  malzeme: 'materials',
  akiskan: 'fluid',
  iktisat: 'economics',
  ekonomi: 'economics',
  mikroiktisat: 'microeconomics',
  makroiktisat: 'macroeconomics',
  muhasebe: 'accounting',
  finans: 'finance',
  piyasa: 'market',
  temel: 'fundamentals',
};

/**
 * Words too common to search on.
 *
 * Both languages in one list, because a syllabus mixes them freely. The cost of an over-broad list
 * is a slightly shorter query; the cost of an under-broad one is a feed full of results that
 * matched the word "the".
 */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'their', 'its', 'are', 'was', 'were',
  'has', 'have', 'been', 'into', 'onto', 'over', 'under', 'between', 'about', 'other', 'some',
  'such', 'than', 'then', 'them', 'these', 'those', 'will', 'shall', 'may', 'can', 'not',
  'introduction', 'week', 'chapter', 'part', 'lecture', 'review', 'exam', 'midterm', 'final',
  'holiday', 'break', 'course', 'topics', 'topic', 'content', 'contents', 'general',
  'ile', 'icin', 'olan', 'olarak', 'gibi', 'daha', 'cok', 'bir', 'ara', 'sinav',
  'hafta', 'konu', 'konular', 'tatil', 'genel', 'ders', 'tekrar', 'vize', 'giris',
]);

/*
 * Enough for a whole term, because this list does two jobs. The first handful are what a provider
 * is actually asked for; the rest are what results are scored against, and a phrase that is never
 * queried still earns its place by being the reason a result can be explained. Callers that want
 * a narrow query pass only the weeks they care about rather than trimming the answer.
 */
const MAX_TERMS = 24;
const MAX_PHRASE_WORDS = 5;
const MIN_TERM_CHARS = 4;

export interface TermInput {
  readonly courseTitle: string;
  readonly topicTitles: readonly string[];
}

/**
 * The phrases worth searching for, most specific first.
 *
 * A syllabus row is not a phrase — it is three or four of them punctuated together, as in
 * `Sequences: Subsequences. Compact sets. The Heine-Borel theorem.`
 * Handing that to a search engine as one string finds nothing at all, which is precisely the
 * failure that makes a discovery feature look broken rather than empty. So it is cut at its own
 * punctuation and each piece stands alone.
 */
export function searchTerms(input: TermInput): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const add = (raw: string): void => {
    const phrase = cleanPhrase(raw);
    if (phrase === null) return;
    const folded = fold(phrase);
    if (seen.has(folded)) return;
    seen.add(folded);
    out.push(phrase);
  };

  for (const topic of input.topicTitles) {
    for (const piece of topic.split(/[:.;•·—–]|\s-\s/)) add(piece);
  }
  add(input.courseTitle);

  /*
   * Ordered by how well a phrase works as a *query*, which is not the same as how long it is.
   *
   * The sweet spot is two or three words. "Heine-Borel Theorem" finds the lecture that covers it;
   * "analysis" finds the entire subject and is useless; and a long heading such as
   * "Further Properties of Continuous Functions and Their Consequences" is over-specific in the other direction — it is a
   * heading rather than a thing anybody indexes, and searching for it returns nothing at all. So
   * the middle band goes first, then the long headings, then the bare words.
   *
   * The sort is stable, so within a band the order is the order of the weeks — which means the
   * first few terms, the ones actually sent to a provider, come from the start of the term.
   */
  const band = (phrase: string): number => {
    const n = wordCount(phrase);
    if (n === 2 || n === 3) return 0;
    return n >= 4 ? 1 : 2;
  };
  return out.sort((a, b) => band(a) - band(b)).slice(0, MAX_TERMS);
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => w.length > 0).length;
}

/**
 * One phrase, translated where a word is Turkish and dropped where it is noise.
 *
 * Returns null rather than an empty string when nothing survives, so the caller never has to
 * decide whether `''` meant "no terms" or "a term that is blank".
 */
function cleanPhrase(raw: string): string | null {
  const kept: string[] = [];

  for (const word of raw.split(/[^A-Za-z0-9ÇĞİÖŞÜçğıöşü+#-]+/)) {
    if (word.length === 0) continue;
    const folded = fold(word);
    if (folded.length < 2 || STOPWORDS.has(folded)) continue;
    // A bare number is a chapter marker, never a subject.
    if (/^\d+$/.test(folded)) continue;
    // Own properties only: a topic like "constructor" must not find Object.prototype.constructor
    // and send a function's source to a catalogue as a query term.
    kept.push(Object.hasOwn(GLOSSARY, folded) ? GLOSSARY[folded]! : word);
  }

  if (kept.length === 0 || kept.length > MAX_PHRASE_WORDS) return null;
  const phrase = kept.join(' ').trim();
  return phrase.length >= MIN_TERM_CHARS ? phrase : null;
}

// --- scoring what came back ----------------------------------------------------------

export interface Scored {
  /** 0–1. Above zero means at least one phrase from the student's own syllabus appeared. */
  readonly score: number;
  /** Those phrases, in the student's own words, for the screen to print (§63). */
  readonly matched: readonly string[];
}

/**
 * How well a found thing matches this course, and which of the student's own words say so.
 *
 * A title match counts for more than a description match, because a description is written to be
 * found while a title is written to be true. Both are counted: a lecture note called
 * `Lecture 13 Summary` says nothing on its own and everything once its description is read.
 */
export function scoreFind(
  found: { readonly title: string; readonly summary?: string | null },
  terms: readonly string[],
): Scored {
  if (terms.length === 0) return { score: 0, matched: [] };

  const title = fold(found.title);
  const summary = fold(found.summary ?? '');

  let total = 0;
  const matched: string[] = [];

  for (const term of terms) {
    const folded = fold(term);
    if (folded.length < MIN_TERM_CHARS) continue;
    const inTitle = title.includes(folded);
    const inSummary = !inTitle && summary.includes(folded);
    if (!inTitle && !inSummary) continue;

    matched.push(term);
    // A multi-word phrase matching is a much stronger signal than a single word matching, and the
    // arithmetic says so rather than a comment saying so.
    const specificity = Math.min(wordCount(term), 3) / 3;
    total += (inTitle ? 1 : 0.4) * (0.4 + 0.6 * specificity);
  }

  // Saturating rather than averaging: three matched phrases is confident, and a fourth should not
  // be able to pull the score back down the way a mean would.
  const score = total === 0 ? 0 : 1 - Math.exp(-total);
  return { score: Math.round(score * 1000) / 1000, matched };
}
