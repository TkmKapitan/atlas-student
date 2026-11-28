/**
 * A question's text, laid out the way a paper sets it.
 *
 * Questions come from three places that each leave their own mess. Text taken out of a PDF loses
 * the spaces at font changes ("Find cos θ forv= (2,1)andw= (-1,3)"), a model glues words to its
 * dollar signs ("for$v= (2,1)$and$w$"), and both run a question's parts into one paragraph:
 * "(a) … (b) … Given … (c) …". On paper every part starts its own line.
 *
 * So, with the mathematics left exactly as written (it is masked first, then put back):
 * - a word glued to mathematics gets its space back, on either side;
 * - a short word glued to a one-letter name before `=` is split ("forv =" → "for v =");
 * - `)and`, `above.Find` and the like get their space;
 * - when a question has parts — (a)(b), (i)(ii), a) b), (1)(2) — each part starts a new line,
 *   and so do "Given", "Hint", "Note" after a sentence.
 *
 * It only moves spaces and line breaks; no character of the question is changed or dropped.
 */

const OPEN = '';
const CLOSE = '';
const MAX = 20_000;

/** The question, tidied. Safe on any text: anything it does not recognise is left as it is. */
export function tidyQuestion(input: string | null | undefined): string {
  if (!input) return '';
  if (input.length > MAX) return input;
  const maths: string[] = [];
  let text = mask(input, maths);

  // Spaces around mathematics. Not before a closing bracket or after an opening one, and not
  // before the "th" of "$n$th" or the "s" of "$x$s".
  text = text.replace(new RegExp(`([\\p{L}0-9,;:.)\\]])${OPEN}`, 'gu'), `$1 ${OPEN}`);
  text = text.replace(new RegExp(`${CLOSE}(?!(?:th|st|nd|rd|s|'s)\\b)([\\p{L}0-9])`, 'gu'), `${CLOSE} $1`);

  // "forv= (2,1)andw= (-1,3)": a short word run into a one-letter name before an equals sign.
  text = text.replace(/\b(for|and|or|if|let|where|when|with|then|of|at|on|to|is|by|so|but)([A-Za-z])(\s*=)(?!=)/gi, '$1 $2$3');
  // An equals sign with a space on one side only: given both.
  text = text.replace(/([A-Za-z0-9)\]])=(?=\s)/g, '$1 =');
  text = text.replace(/(\s)=([A-Za-z0-9(\[-])/g, '$1= $2');
  // ")and", "]for".
  text = text.replace(/([)\]])(and|or|for|if|where|with|then|is|are|in)\b/g, '$1 $2');
  // "above.Find", "true?Explain", "below:Let".
  text = text.replace(/([a-z]{2})([.?:;])([A-Z][a-z])/g, '$1$2 $3');

  text = breakParts(text);
  text = text.replace(/([.?!:])[ \t]+(Given|Hint|Note|Notice)\b/g, '$1\n$2');

  // Tidy the spaces that are left: no runs, none at a line's ends.
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');

  return unmask(text, maths);
}

/** Each part of a question on its own line, when there are at least two parts in order. */
function breakParts(text: string): string {
  const families: readonly (readonly [RegExp, readonly string[]])[] = [
    [/\(([a-h])\)/g, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']],
    [/\((i{1,3}|iv|vi{0,3}|ix|x)\)/g, ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x']],
    [/\(([1-9])\)/g, ['1', '2', '3', '4', '5', '6', '7', '8', '9']],
  ];
  for (const [pattern, order] of families) {
    const seen = [...text.matchAll(pattern)].map((m) => m[1] ?? '');
    if (!(seen.includes(order[0] ?? '') && seen.includes(order[1] ?? ''))) continue;
    // A label starts a part when it stands after a space — "f(a)" has none — and is not a
    // reference like "as in (a)" or "part (b)".
    text = text.replace(
      new RegExp(`([^\\n \\t])(?<!\\b(?:in|of|from|part|parts|and|or|using|see|to|by|with))[ \\t]+(?=${pattern.source})`, 'g'),
      '$1\n',
    );
  }
  // "a) … b) …" with no opening bracket.
  const bare = [...text.matchAll(/(?:^|[\s.;:])([a-h])\)\s/g)].map((m) => m[1]);
  if (bare.includes('a') && bare.includes('b')) {
    text = text.replace(/([^\n \t])[ \t]+(?=[a-h]\)\s)/g, '$1\n');
  }
  return text;
}

/** Mathematics out of the way: each formula becomes a placeholder, put back by `unmask`. */
function mask(text: string, maths: string[]): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && (text[i + 1] === '(' || text[i + 1] === '[')) {
      const close = text[i + 1] === '(' ? '\\)' : '\\]';
      const end = text.indexOf(close, i + 2);
      if (end !== -1) {
        maths.push(text.slice(i, end + 2));
        out += `${OPEN}${maths.length - 1}${CLOSE}`;
        i = end + 2;
        continue;
      }
    }
    if (ch === '\\' && text[i + 1] === '$') {
      out += '\\$';
      i += 2;
      continue;
    }
    if (ch === '$') {
      const delim = text[i + 1] === '$' ? '$$' : '$';
      let j = i + delim.length;
      let end = -1;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text.startsWith(delim, j)) { end = j; break; }
        j += 1;
      }
      const inner = end === -1 ? '' : text.slice(i + delim.length, end);
      // "costs $5 and $6" is money: no space just inside a real pair.
      if (end !== -1 && inner.length > 0 && (delim === '$$' || !/^\s|\s$/.test(inner))) {
        maths.push(text.slice(i, end + delim.length));
        out += `${OPEN}${maths.length - 1}${CLOSE}`;
        i = end + delim.length;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function unmask(text: string, maths: readonly string[]): string {
  return text.replace(new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g'), (_, n: string) => maths[Number(n)] ?? '');
}
