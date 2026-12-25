/**
 * The student's personal details, taken out on this computer before anything goes to a cloud model.
 *
 * The data policy (redaction.ts) already keeps whole kinds of data home: identity, schedule and
 * learning history never go to a cloud model at all. What does go — coursework and the student's
 * own questions — can still carry personal details by accident: a name on a scanned assignment, an
 * e-mail in a lecturer's slide footer, a phone number typed into a question. Those are replaced
 * here, on this computer, by plain rules (no model is asked, local or cloud), before the request
 * is built. A model running on this computer gets the text as it is.
 *
 * What is replaced:
 * - the names the app knows to be personal (the student's own, given by the caller), whole and
 *   word by word, with or without Turkish letters, in Turkish capitals too (ELİF, IŞIL), across a
 *   line break, and with a Turkish case ending written without an apostrophe (Elifin, Elif'e) — by
 *   a stable stand-in such as [PERSON_1], put back into the answer when it returns. A whole name is
 *   found in any case; a single word of it only when it starts with a capital, as names do;
 * - e-mail addresses, phone numbers (Turkish mobile and landline, and any number written with a
 *   leading +), Turkish ID numbers (11 digits that pass the ID checksum), IBANs, and card numbers
 *   (13–19 digits that pass the Luhn check) — by [email], [phone], [id number], [iban], [card].
 *
 * Numbers in mathematics are left alone: only digits shaped like these, and passing their checks
 * where there is one, are replaced.
 */

export interface PersonalScrub {
  readonly text: string;
  /** Stand-in → original, to put names back into the model's answer. */
  readonly back: ReadonlyMap<string, string>;
  readonly replaced: number;
}

const TURKISH: Readonly<Record<string, string>> = {
  İ: 'i', I: 'i', ı: 'i', i: 'i', Ş: 's', ş: 's', Ğ: 'g', ğ: 'g', Ç: 'c', ç: 'c', Ö: 'o', ö: 'o', Ü: 'u', ü: 'u',
};

/**
 * One character for one: Turkish letters to plain ones (the dotted and the dotless i alike), then
 * lower case. The result has exactly the length of the text, so a match found in it is the same
 * span in the text. (JavaScript's own case folding keeps İ and i apart, and its lower case of İ is
 * two characters long.)
 */
function fold(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    const plain = TURKISH[c];
    if (plain) {
      out += plain;
      continue;
    }
    const low = c.toLowerCase();
    out += low.length === 1 ? low : c;
  }
  return out;
}

/** Names that stand for "no name given" (Setup's default): never looked for, or every "student" would go. */
const PLACEHOLDER = /^(?:student|test student|öğrenci|ogrenci|ogrenci adi|öğrenci adı)$/i;

/** Turkish case endings written straight onto a name (Elifin, Elife, Elifte, Elifle), folded. */
const SUFFIX = '(?:n?[iu]n|y?[eaiu]|[dt][ea]n?|y?l[ea]|l[ea]r(?:[iu]n?)?)?';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Names that are also everyday words, in English or Turkish ("Can", "Deniz", "Kaya", "Demir"): a
 * single word of a name like these is not looked for on its own — "we can see", "demir oksit" stay
 * as written. The whole name still is.
 */
const EVERYDAY = new Set(
  (
    'can may will mark bill gene rose grace faith hope june april august ray max sky star sun ' +
    'deniz umut isik su ay yildiz bahar kaya demir gunes toprak celik dogan aydin arslan aslan ozturk ' +
    'kurt kilic tas koc yilmaz polat sahin ozdemir erdem ilker cicek nehir dere irmak bulut ruzgar ' +
    'yagmur kar dag orman ates hayat sevgi mutlu ' +
    'ada ali ela nur zeki akin barıs baris onur ozgur kader sevda yasemin lale gul'
  ).split(' '),
);

interface Spelling {
  /** The folded words of the name, looked for in the folded text with any space between them. */
  readonly words: readonly string[];
  /** A whole name is found in any case; one word of it only when it starts with a capital, as names do. */
  readonly anyCase: boolean;
}

/** Every spelling of a name worth looking for: whole, and each word of it that is not an everyday word. */
function spellings(names: readonly string[]): Spelling[] {
  const out = new Map<string, Spelling>();
  for (const raw of names) {
    const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (name.length < 3 || PLACEHOLDER.test(name)) continue;
    const words = fold(name).split(' ');
    if (words.length > 1 || !EVERYDAY.has(words[0]!)) out.set(words.join(' '), { words, anyCase: true });
    if (words.length > 1) {
      for (const word of words) {
        if (word.length < 3 || EVERYDAY.has(word) || out.has(word)) continue;
        out.set(word, { words: [word], anyCase: false });
      }
    }
  }
  // Longest first: "Ayşe Kaya" before "Ayşe".
  return [...out.values()].sort((a, b) => b.words.join(' ').length - a.words.join(' ').length);
}

/** Where the names are in the text: spans of the name itself (not its case ending), none overlapping. */
function nameSpans(text: string, names: readonly string[]): { start: number; end: number }[] {
  const folded = fold(text);
  const taken: { start: number; end: number }[] = [];
  const free = (start: number, end: number) => taken.every((t) => end <= t.start || start >= t.end);
  for (const { words, anyCase } of spellings(names)) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${words.map(escape).join('\\s+')})${SUFFIX}(?![\\p{L}\\p{N}])`, 'gu');
    for (const m of folded.matchAll(pattern)) {
      const start = m.index;
      const end = start + m[1]!.length;
      const first = text[start]!;
      if (!anyCase && first === first.toLocaleLowerCase('tr')) continue; // "zorlu bir soru" is not a name
      if (free(start, end)) taken.push({ start, end });
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,8}/gu;
/** Turkish numbers: 05xx xxx xx xx, (0212) xxx xx xx, +90 …; and anything else written with a leading +. */
const PHONE_TR = /(?<![\p{N}+])(?:\+?90[\s.-]?)?\(?0?[2-5]\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\p{N})/gu;
const PHONE_PLUS = /(?<![\p{N}])\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}(?!\p{N})/gu;
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
const ELEVEN = /(?<!\p{N})\d{11}(?!\p{N})/gu;
const CARDISH = /(?<!\p{N})\d(?:[ -]?\d){12,18}(?!\p{N})/gu;

/** The Turkish ID number checksum: an 11-digit number that is not one is left alone. */
export function isTurkishId(digits: string): boolean {
  if (!/^[1-9]\d{10}$/.test(digits)) return false;
  const d = [...digits].map(Number);
  const odd = d[0]! + d[2]! + d[4]! + d[6]! + d[8]!;
  const even = d[1]! + d[3]! + d[5]! + d[7]!;
  const tenth = (((odd * 7 - even) % 10) + 10) % 10;
  if (tenth !== d[9]) return false;
  return d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10];
}

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Whether a phone-shaped match is a phone number and not, say, a sum written with spaces. */
function looksLikePhone(match: string): boolean {
  const digits = match.replace(/\D/g, '');
  if (match.trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15;
  // Turkish: ten digits after the trunk 0 (or 90), grouped as phones are — or written in one run
  // when the trunk 0 or 90 is there (0 5xx xxx xx xx with no spaces), which a number in mathematics hardly ever is.
  const national = digits.replace(/^90/, '').replace(/^0/, '');
  if (national.length !== 10) return false;
  return /[\s.()-]/.test(match) || /^(?:90|0)[2-5]\d{9}$/.test(digits);
}

/**
 * The text with the personal details taken out. Pass the same `back` map for every message of one
 * request, so a name has one stand-in across all of them and the answer gets the right name back.
 */
export function scrubPersonal(text: string, names: readonly string[] = [], back: Map<string, string> = new Map()): PersonalScrub {
  let replaced = 0;
  let out = text.normalize('NFC');

  const spans = nameSpans(out, names);
  if (spans.length > 0) {
    const key = (s: string) => fold(s).replace(/\s+/g, ' ');
    let rebuilt = '';
    let at = 0;
    for (const { start, end } of spans) {
      const found = out.slice(start, end);
      // One stand-in per name, however it was written, so the model still sees one person.
      let token = [...back.entries()].find(([, original]) => key(original) === key(found))?.[0];
      if (!token) {
        token = `[PERSON_${back.size + 1}]`;
        back.set(token, found.replace(/\s+/g, ' '));
      }
      rebuilt += out.slice(at, start) + token;
      at = end;
      replaced++;
    }
    out = rebuilt + out.slice(at);
  }

  const swap = (pattern: RegExp, label: string, keep: (m: string) => boolean = () => true) => {
    out = out.replace(pattern, (m) => {
      if (!keep(m)) return m;
      replaced++;
      return label;
    });
  };
  swap(EMAIL, '[email]');
  swap(IBAN, '[iban]', (m) => m.replace(/ /g, '').length >= 15);
  swap(ELEVEN, '[id number]', isTurkishId);
  swap(CARDISH, '[card]', (m) => {
    const digits = m.replace(/\D/g, '');
    return digits.length >= 13 && digits.length <= 19 && luhn(digits) && !/^(\d)\1+$/.test(digits);
  });
  swap(PHONE_PLUS, '[phone]', looksLikePhone);
  swap(PHONE_TR, '[phone]', looksLikePhone);

  return { text: out, back, replaced };
}

/** The model's answer, with the names it was given as stand-ins put back. */
export function restorePersonal(text: string, back: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [token, original] of back) out = out.split(token).join(original);
  return out;
}
