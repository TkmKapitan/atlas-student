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
 *   word by word, in any case, with or without Turkish letters — by a stable stand-in such as
 *   [PERSON_1], put back into the answer when it returns;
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

const fold = (s: string): string =>
  s
    .replace(/[çÇ]/g, (c) => (c === 'ç' ? 'c' : 'C'))
    .replace(/[ğĞ]/g, (c) => (c === 'ğ' ? 'g' : 'G'))
    .replace(/[ıİ]/g, (c) => (c === 'ı' ? 'i' : 'I'))
    .replace(/[öÖ]/g, (c) => (c === 'ö' ? 'o' : 'O'))
    .replace(/[şŞ]/g, (c) => (c === 'ş' ? 's' : 'S'))
    .replace(/[üÜ]/g, (c) => (c === 'ü' ? 'u' : 'U'));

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
  readonly form: string;
  /** A whole name is found in any case; one word of it only as written (capitalised, as names are). */
  readonly anyCase: boolean;
}

/** Every spelling of a name worth looking for: whole and each word, as written and without Turkish letters. */
function spellings(names: readonly string[]): Spelling[] {
  const out = new Map<string, Spelling>();
  for (const raw of names) {
    const name = raw.replace(/\s+/g, ' ').trim();
    if (name.length < 3) continue;
    const words = name.split(' ');
    if (words.length > 1 || !EVERYDAY.has(fold(name).toLowerCase())) {
      for (const form of [name, fold(name)]) out.set(form, { form, anyCase: true });
    }
    if (words.length > 1) {
      for (const word of words) {
        if (word.length < 3 || EVERYDAY.has(fold(word).toLowerCase())) continue;
        for (const form of [word, fold(word)]) if (!out.has(form)) out.set(form, { form, anyCase: false });
      }
    }
  }
  // Longest first: "Ayşe Kaya" before "Ayşe".
  return [...out.values()].sort((a, b) => b.form.length - a.form.length);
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
  // Turkish: ten digits after the trunk 0 (or 90), grouped as phones are.
  const national = digits.replace(/^90/, '').replace(/^0/, '');
  return national.length === 10 && /[\s.()-]/.test(match);
}

export function scrubPersonal(text: string, names: readonly string[] = []): PersonalScrub {
  const back = new Map<string, string>();
  let replaced = 0;
  let out = text;

  spellings(names).forEach(({ form, anyCase }) => {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escape(form)}(?![\\p{L}\\p{N}])`, anyCase ? 'giu' : 'gu');
    out = out.replace(pattern, (found) => {
      // One stand-in per name as first written, so the model still sees one person.
      const key = fold(found).toLowerCase();
      let token = [...back.entries()].find(([, original]) => fold(original).toLowerCase() === key)?.[0];
      if (!token) {
        token = `[PERSON_${back.size + 1}]`;
        back.set(token, found);
      }
      replaced++;
      return token;
    });
  });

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
