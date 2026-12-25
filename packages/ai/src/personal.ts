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
 *   found in any case and its words in any order (KAYA Ali, "Kaya, Ali"); its words near one another
 *   with capitals, as a form writes them (Adı: Ali / Soyadı: Kaya), even when they are everyday
 *   words; and one word of it alone only when it starts with a capital, is spelt as in the name or
 *   more plainly (Okyanusoglu, never Şema for Sema), is not an everyday word, and does not start a
 *   term ("Taylor series", "Young's modulus", "Ege Bölgesi");
 * - e-mail addresses, phone numbers (Turkish mobile and landline, and any number written with a
 *   leading +), Turkish ID numbers (11 digits that pass the ID checksum), IBANs, and card numbers
 *   (13–19 digits in one run or in groups as cards print them, passing the Luhn check) — by
 *   [email], [phone], [id number], [iban], [card].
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
  Â: 'a', â: 'a', Î: 'i', î: 'i', Û: 'u', û: 'u',
};

/** Letters with a mark a plain spelling leaves off: Okyanusoglu may be Okyanusoğlu, Şema is not Sema. */
const MARKED = new Set([...'ŞşĞğÇçÖöÜüÂâÎîÛû']);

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
    'ada ali ela nur zeki akin barıs baris onur ozgur kader sevda yasemin lale gul ' +
    // Months, places and words that are names too.
    'ocak subat mart nisan mayis haziran temmuz agustos eylul ekim kasim aralik ' +
    'asya avrupa afrika ege akdeniz karadeniz marmara anadolu trakya firat dicle ceyhan seyhan tuna ' +
    'derin doga tan savas volkan kaplan ceylan mercan inci elmas zumrut yakut pinar damla serap ufuk ' +
    'evren ozan sultan gonul sevinc cagri tunc altin gumus cinar meltem simge imge oyku sarp dilek ' +
    'mehtap hulya ruya ozlem hilal emel ulku feza huzur nese sefa safa kartal ' +
    'young white black brown green gray grey king long short hill wood stone bell page cook miller ' +
    'baker mason park lane hall summer dawn eve joy iris lily violet amber ruby pearl jade river ' +
    'brook forest rain storm frank pat sue chase drew hunter miles grant lance wade rob pierce rich ' +
    // Surnames and given names that are everyday Turkish words ("Yıldırım nasıl oluşur?", "Kara delik").
    'yildirim kara sen sari simsek keskin avci cetin korkmaz gunduz yuksel bozkurt uysal cakir durmaz ' +
    'yavuz altun acar guler kalkan bayram temiz sonmez parlak demirci ilke gizem bilge hande oya nil ' +
    'ezgi sila eda naz umit mert yigit baran berk kutlu kerem gurur kadir kemal irfan hikmet nimet nazli'
  ).split(' '),
);

/**
 * Words that, after a name's word, make it a term rather than a person, folded: "Taylor series",
 * "Stokes' theorem", "Newton's second law", "Newton–Raphson method", "Taylor and Maclaurin series",
 * "Ege Bölgesi", "Arf değişmezi".
 */
const TERM = new RegExp(
  "^(?:['’]s?)?(?:(?:\\s*[-–—]\\s*|\\s+(?:and|ve|&)\\s+)\\p{L}+(?:['’]s?)?)*\\s+" +
    '(?:(?:first|second|third|fourth|zeroth|1st|2nd|3rd|4th|birinci|ikinci|ucuncu|dorduncu)\\s+)?(?:' +
    'theory|theories|hypothesis|chain|chains|machine|machines|multiplier|multipliers|sequence|sequences|' +
    'sum|sums|structure|structures|form|forms|correlation|exact|apparatus|syndrome|disease|invariant|' +
    'invariants|bound|bounds|graph|graphs|plot|interpolation|transformation|index|rank|algebra|algebras|' +
    'group|groups|ring|rings|norm|norms|measure|stability|code|codes|bracket|brackets|cell|cells|reaction|' +
    'reagent|rearrangement|synthesis|mechanism|cipher|surface|' +
    'degismezi|zinciri|zincirleri|makinesi|carpani|carpanlari|dizisi|dizileri|toplami|toplamlari|yapisi|' +
    'formu|korelasyonu|hipotezi|kurami|teorisi|sendromu|hastaligi|aygiti|cismi|grafigi|indeksi|cebiri|' +
    'grubu|halkasi|normu|olcusu|tepkimesi|reaksiyonu|sentezi|mekanizmasi|sifresi|yuzeyi|' +
    'series|theorem|law|laws|effect|modulus|rule|equation|equations|principle|constant|number|numbers|method|' +
    'function|distribution|test|transform|expansion|approximation|polynomial|polynomials|formula|inequality|' +
    'identity|lemma|conjecture|paradox|problem|algorithm|model|scale|coefficient|ratio|curve|space|matrix|' +
    'integral|limit|cycle|diagram|table|criterion|process|operator|condition|conditions|field|system|' +
    'serisi|acilimi|polinomu|teoremi|yasasi|yasalari|kanunu|kurali|denklemi|esitsizligi|formulu|ilkesi|' +
    'sabiti|yontemi|metodu|fonksiyonu|dagilimi|testi|donusumu|etkisi|modulu|katsayisi|orani|egrisi|uzayi|' +
    'matrisi|integrali|cevrimi|dongusu|diyagrami|tablosu|modeli|algoritmasi|problemi|paradoksu|lemmasi|' +
    'sanisi|sayisi|sayilari|olcegi|kriteri|sureci|operatoru|kosulu|ogrenme|ogrenmesi|bolgesi|nehri|dagi|' +
    'golu|denizi|korfezi|ovasi|havzasi|adasi|bogazi|bilimleri|bilimi' +
    ')(?![\\p{L}\\p{N}])',
  'u',
);

/** How close (in characters) the words of a name are to be read as the name when not side by side. */
const NEAR = 40;

interface Spelling {
  /** The folded words of the name, in its own order. */
  readonly words: readonly string[];
  /** Its words as written, to tell a word spelt as in the name from one that only folds to it. */
  readonly written: readonly string[];
}

/** The names worth looking for: not too short, not Setup's placeholder. */
function spellings(names: readonly string[]): Spelling[] {
  const out = new Map<string, Spelling>();
  for (const raw of names) {
    const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (name.length < 3 || PLACEHOLDER.test(name)) continue;
    const words = fold(name).split(' ');
    const written = name.split(' ');
    out.set(words.join(' '), { words, written });
    // Two given names, and a paper that writes one of them ("Ali Kaya" for Ali Rıza Kaya, "M. Ali
    // Yılmaz"): every two of the name's words are the name too.
    if (words.length >= 3 && words.length <= 4) {
      for (let i = 0; i < words.length; i++) {
        for (let j = i + 1; j < words.length; j++) {
          const pair = [words[i]!, words[j]!];
          if (!out.has(pair.join(' '))) out.set(pair.join(' '), { words: pair, written: [written[i]!, written[j]!] });
        }
      }
    }
  }
  // Longest first: "Ayşe Kaya" before "Ayşe".
  return [...out.values()].sort((a, b) => b.words.join(' ').length - a.words.join(' ').length);
}

/** Every order of a name's words (up to three of them): KAYA Ali is Ali Kaya. */
function orders(words: readonly string[]): (readonly string[])[] {
  if (words.length < 2 || words.length > 3) return [words];
  if (words.length === 2) return [words, [words[1]!, words[0]!]];
  const [a, b, c] = words as [string, string, string];
  return [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
}

/** Whether a word found in the text is spelt as in the name, or more plainly (no mark the name lacks). */
function plainerOrSame(found: string, own: string): boolean {
  if (found.length !== own.length) return false;
  for (let i = 0; i < found.length; i++) {
    const f = found[i]!;
    if (MARKED.has(f) && f.toLocaleLowerCase('tr') !== own[i]!.toLocaleLowerCase('tr')) return false;
  }
  return true;
}

/** Where the names are in the text: spans of the name itself (not its case ending), none overlapping. */
function nameSpans(text: string, names: readonly string[]): { start: number; end: number }[] {
  const folded = fold(text);
  const taken: { start: number; end: number }[] = [];
  const free = (start: number, end: number) => taken.every((t) => end <= t.start || start >= t.end);
  const capital = (at: number) => {
    const c = text[at]!;
    return c !== c.toLocaleLowerCase('tr');
  };
  const find = (words: readonly string[], between: string) =>
    [
      ...folded.matchAll(
        new RegExp(`(?<![\\p{L}\\p{N}])(${words.map(escape).join(between)})${SUFFIX}(?![\\p{L}\\p{N}])`, 'gu'),
      ),
    ].map((m) => ({ start: m.index, end: m.index + m[1]!.length }));
  const all = spellings(names);
  // A term rather than a person: a term's head follows, or a second name with a dash ("Cauchy–Schwarz").
  const termAfter = (end: number) => TERM.test(folded.slice(end, end + 60)) || /^\s?[-–—]\s?\p{Lu}/u.test(text.slice(end, end + 4));

  // The whole name, in any case, its words in any order, with spaces or a comma between them.
  for (const { words } of all) {
    if (words.length < 2) continue;
    for (const order of orders(words)) {
      for (const hit of find(order, '(?:\\s*,\\s*|\\s+)')) if (free(hit.start, hit.end)) taken.push(hit);
    }
  }

  // Its words near one another, each with a capital as names are written (a form's "Adı: Ali" over
  // "Soyadı: Kaya"): together they are the name, everyday words or not.
  for (const { words } of all) {
    if (words.length < 2) continue;
    const hits = words.map((w) =>
      find([w], '').filter((h) => capital(h.start) && free(h.start, h.end) && !termAfter(h.end)),
    );
    if (hits.some((h) => h.length === 0)) continue;
    for (const first of hits[0]!) {
      const near = hits.slice(1).map((list) => list.find((h) => Math.abs(h.start - first.start) <= NEAR));
      if (near.some((h) => h === undefined)) continue;
      for (const hit of [first, ...(near as { start: number; end: number }[])]) {
        if (free(hit.start, hit.end)) taken.push(hit);
      }
    }
  }

  // One word of it alone (a one-word name too), with a capital:
  // spelt as in the name or more plainly, not an everyday word, not the start of a term.
  for (const { words, written } of all) {
    words.forEach((word, i) => {
      if (word.length < 3 || EVERYDAY.has(word)) return;
      for (const hit of find([word], '')) {
        if (!free(hit.start, hit.end)) continue;
        // "zorlu bir soru", "elif x > 0:", "bu ilke" are not names: a name is written with a capital.
        if (!capital(hit.start)) continue;
        if (!plainerOrSame(text.slice(hit.start, hit.end), written[i]!)) continue;
        if (termAfter(hit.end)) continue;
        taken.push(hit);
      }
    });
  }
  return taken.sort((a, b) => a.start - b.start);
}

const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,8}/gu;
/** Turkish numbers: 05xx xxx xx xx, (0212) xxx xx xx, +90 …; and anything else written with a leading +. */
const PHONE_TR = /(?<![\p{N}+])(?:\+?90[\s.-]?)?\(?0?[2-5]\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\p{N})/gu;
const PHONE_PLUS = /(?<![\p{N}])\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}(?!\p{N})/gu;
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
const ELEVEN = /(?<!\p{N})\d{11}(?!\p{N})/gu;
/** A card number as cards print it: one run of digits, groups of four (the same mark between them), or 4-6-5. */
const CARDISH = /(?<![\p{N}.,])(?:\d{13,19}|\d{4}([ -])\d{4}\1\d{4}\1\d{1,4}(?:\1\d{1,3})?|\d{4}([ -])\d{6}\2\d{4,5})(?![\p{N}]|[.,]\d)/gu;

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

/** The IBAN check digits (mod 97 is 1): "CE34 EXAM WILL COVER" is not one. */
function ibanChecks(match: string): boolean {
  const flat = match.replace(/ /g, '').toUpperCase();
  const moved = flat.slice(4) + flat.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const value = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

/** Whether a phone-shaped match is a phone number and not, say, a sum written with spaces. */
function looksLikePhone(match: string): boolean {
  const digits = match.replace(/\D/g, '');
  // "+12 500 000 TL" is money: a number written with + is a phone from ten digits on.
  if (match.trim().startsWith('+')) return digits.length >= 10 && digits.length <= 15;
  // Turkish: ten digits after the trunk 0 (or 90), grouped as phones are — or written in one run
  // when the trunk 0 or 90 is there (0 5xx xxx xx xx with no spaces), which a number in mathematics hardly ever is.
  const national = digits.replace(/^90/, '').replace(/^0/, '');
  if (national.length !== 10) return false;
  // With no trunk 0, no 90 and no (area code), only a mobile (5xx): "245 312 18 27" is a data list.
  const marked = /^\s*(?:\+|\(|0|90)/.test(match);
  if (!marked && !national.startsWith('5')) return false;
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
    // The same name in any order or spelling is one key: "Kaya, Ali" and "Ali Kaya".
    const key = (s: string) => fold(s).split(/[\s,]+/).filter(Boolean).sort().join(' ');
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
  swap(IBAN, '[iban]', (m) => m.replace(/ /g, '').length >= 15 && ibanChecks(m));
  swap(ELEVEN, '[id number]', isTurkishId);
  swap(CARDISH, '[card]', (m) => {
    const digits = m.replace(/\D/g, '');
    // Cards start 2–6 (Mastercard, Amex, Visa, Discover, UnionPay) or 9792 (Troy): not 0 or 1 as a
    // binary number does, nor 7 as 2^46 = 70368744177664 does; nor one digit over and over.
    return digits.length >= 13 && digits.length <= 19 && /^(?:[2-6]|9792)/.test(digits) && luhn(digits) && !/^(\d)\1+$/.test(digits);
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
