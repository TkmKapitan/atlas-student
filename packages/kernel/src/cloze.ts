/**
 * A sentence with part of it hidden: `The derivative of $\sin x$ is {{c::$\cos x$}}`.
 *
 * Anki's own marker is accepted too (`{{c1::…}}`), so a card typed from habit works. The end of a
 * hidden part is found by counting braces rather than by the first `}}`, because mathematics is
 * full of them: `{{c::$\frac{1}{x^{2}}$}}` hides the whole fraction.
 */

export interface ClozePart {
  readonly kind: 'text' | 'hidden';
  readonly value: string;
}

const OPEN = /\{\{c\d*::/g;

export function clozeParts(text: string): ClozePart[] {
  const parts: ClozePart[] = [];
  let at = 0;
  OPEN.lastIndex = 0;
  for (;;) {
    OPEN.lastIndex = at;
    const open = OPEN.exec(text);
    if (!open) break;
    const start = open.index + open[0].length;
    let depth = 0;
    let end = -1;
    for (let i = start; i < text.length - 1; i++) {
      const ch = text[i];
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        if (depth > 0) depth--;
        else if (text[i + 1] === '}') {
          end = i;
          break;
        }
      }
    }
    // An opening with no end is ordinary text: nothing is hidden by half a marker.
    if (end < 0) break;
    if (open.index > at) parts.push({ kind: 'text', value: text.slice(at, open.index) });
    const hidden = text.slice(start, end).trim();
    if (hidden.length > 0) parts.push({ kind: 'hidden', value: hidden });
    at = end + 2;
  }
  if (at < text.length) parts.push({ kind: 'text', value: text.slice(at) });
  return parts;
}

export const hasCloze = (text: string): boolean => clozeParts(text).some((p) => p.kind === 'hidden');

/** The question side: every hidden part replaced by a blank. */
export function clozeFront(text: string, blank = '[ … ]'): string {
  const parts = clozeParts(text);
  if (!parts.some((p) => p.kind === 'hidden')) return text;
  return parts.map((p) => (p.kind === 'hidden' ? blank : p.value)).join('');
}

/** The sentence whole, markers taken off. */
export function clozeFull(text: string): string {
  const parts = clozeParts(text);
  if (!parts.some((p) => p.kind === 'hidden')) return text;
  return parts.map((p) => p.value).join('');
}
