/**
 * Text a model wrote, checked before a student is shown it.
 *
 * A reasoning model sometimes writes its thinking into the answer itself: "Actually we need to
 * include dy/dx. Let's just write the JSON directly." — inside what should have been one clean
 * sentence of mathematics. Or it fills a field with "$ $ $ $ …". Such text is never shown; the
 * thing it belonged to is written again.
 *
 * `leaked` says whether a piece of text has that kind of damage. `mendLatex` puts back the
 * backslash a JSON grammar most often eats where nothing else will (`\lim_{xto c}`).
 */

const META = [
  /\b(wait|hmm|oops)[,.!]/i,
  /\bactually,?\s+(we|i|let|the|it|no)\b/i,
  /\blet'?s\s+(just\s+)?(write|produce|make|fix|include|output|use|try|check|re-?write)\b/i,
  /\bwe\s+(need|have|should|must)\s+to\s+(include|write|produce|make|output|fix|ensure)\b/i,
  /\b(json|true_statement|false_statement|why_false|the schema|final strings?|final answer:)\b/i,
  /\b(as an ai|i cannot|i can't|i will now|here is the|here are the)\b/i,
];

export function leaked(text: string | null | undefined): boolean {
  if (!text) return false;
  const t = text.trim();
  if (META.some((re) => re.test(t))) return true;
  // Empty mathematics, repeated: "$ $ $ $".
  if (/(\$\s*){6,}/.test(t) || /\$\s+\$\s+\$/.test(t)) return true;
  // Unpaired dollar signs (an escaped one does not count).
  const dollars = (t.replace(/\\\$/g, '').match(/\$/g) ?? []).length;
  if (dollars % 2 === 1) return true;
  // Cut off mid-thought.
  if (/[{[(,]\s*$/.test(t)) return true;
  return false;
}

/** `\lim_{xto c}` → `\lim_{x\to c}`, `x to infty` stays as is: only the glued form inside a subscript. */
export function mendLatex(text: string): string {
  return text.replace(/_\{\s*([A-Za-z])to\s*([^}]*)\}/g, '_{$1\\to $2}').replace(/\\infty\b/g, '\\infty');
}
