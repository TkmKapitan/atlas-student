/**
 * The core sentences that are built around a value, in Turkish.
 *
 * SERVER_TR knows fixed sentences word for word; a sentence like "rate limited; retry in 30s"
 * carries a number, so it is never in that table and used to stay English. Here the same sentence
 * is a template with {slots} (letters only), and the Turkish uses the same slot names, in any
 * order. matchTemplate reads the values back out of a message by walking forward through the
 * literal pieces — no regular expressions, no eval, no backtracking — so a message crafted to
 * look almost like a template cannot make the window do more than linear work.
 */

export const SERVER_TR_TEMPLATES: ReadonlyArray<readonly [en: string, tr: string]> = [
  ['file is larger than the {mb} MB limit', 'dosya {mb} MB sınırından büyük'],
  ['could not bind {host}:{port} — is ATLAS already running?', '{host}:{port} adresine bağlanılamadı — ATLAS zaten çalışıyor mu?'],
  ['rate limited; retry in {sec}s', 'hız sınırına takıldın; {sec} sn sonra tekrar dene'],
  ['too many attempts; retry in {sec}s', 'çok fazla deneme yaptın; {sec} sn sonra tekrar dene'],
  ['Nothing could be taken: {files}.', 'Hiçbir dosya alınamadı: {files}.'],
  ['ATLAS only reads course catalogues from {hosts}', 'ATLAS ders kataloglarını yalnızca şu adreslerden okur: {hosts}'],
  ['the catalogue answered {status}', 'katalog {status} yanıtını verdi'],
  ['could not download the feed: {reason}', 'akış indirilemedi: {reason}'],
  ['the feed\'s {name} could not be read: {reason}', 'akışın {name} dosyası okunamadı: {reason}'],
  ['the feed has no {name}', 'akışta {name} yok'],
  ['that document has {pages} pages', 'o belgede {pages} sayfa var'],
  ['nothing is asking for a note called "{slug}"', '"{slug}" adlı bir not istenmiyor'],
  ['no scheduled task called "{key}"', '"{key}" adlı zamanlanmış bir görev yok'],
  ['"{key}" is not defined in this build', '"{key}" bu sürümde tanımlı değil'],
  ['stop {stop} is not being watched', '{stop} durağı izlenmiyor'],
];

const MAX_MESSAGE_LENGTH = 2000;

function lettersOnly(name: string): boolean {
  if (name.length === 0) return false;
  for (let i = 0; i < name.length; i += 1) {
    const c = name.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 65 && c <= 90))) return false;
  }
  return true;
}

/** Alternating pieces: literals[0] slots[0] literals[1] slots[1] … literals[n]. */
function splitTemplate(template: string): { literals: string[]; slots: string[] } | null {
  const literals: string[] = [];
  const slots: string[] = [];
  let start = 0;
  let i = 0;
  while (i < template.length) {
    if (template.charAt(i) === '{') {
      const close = template.indexOf('}', i + 1);
      if (close === -1) return null;
      const name = template.slice(i + 1, close);
      if (!lettersOnly(name)) return null;
      literals.push(template.slice(start, i));
      slots.push(name);
      i = close + 1;
      start = i;
    } else {
      i += 1;
    }
  }
  literals.push(template.slice(start));
  return { literals, slots };
}

/**
 * The slot values a message carries under a template, or null when it does not fit. The message
 * must start with the first literal piece and end with the last; each slot takes the text up to
 * the next literal piece, found by searching forward only. Every value must be non-empty, and
 * two slots with no literal between them make the template invalid.
 */
export function matchTemplate(template: string, message: string): Record<string, string> | null {
  if (message.length > MAX_MESSAGE_LENGTH) return null;
  const parts = splitTemplate(template);
  if (parts === null) return null;
  const { literals, slots } = parts;
  const first = literals[0] ?? '';
  const last = literals[literals.length - 1] ?? '';
  if (!message.startsWith(first) || !message.endsWith(last)) return null;
  if (slots.length === 0) return message === template ? {} : null;
  for (let i = 1; i < literals.length - 1; i += 1) {
    if (literals[i] === '') return null;
  }
  const values: Record<string, string> = {};
  let pos = first.length;
  const end = message.length - last.length;
  for (let i = 0; i < slots.length; i += 1) {
    const name = slots[i] ?? '';
    let value: string;
    if (i === slots.length - 1) {
      value = message.slice(pos, end);
    } else {
      const next = literals[i + 1] ?? '';
      const at = message.indexOf(next, pos);
      if (at === -1 || at > end) return null;
      value = message.slice(pos, at);
      pos = at + next.length;
    }
    if (value.length === 0) return null;
    values[name] = value;
  }
  return values;
}
