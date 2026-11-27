/**
 * How a model is asked to write mathematics: the one way every screen can draw it.
 *
 * The screens read LaTeX between dollar signs (`@atlas/kernel/math-text`) and draw fractions,
 * powers, roots and matrices from it. Asked for nothing in particular, a model writes `e^{2x}` one
 * time, `e^(2x)` the next and `e**(2*x)` after that, and the student reads code. The last sentence
 * is for JSON: a backslash written once inside a JSON string is an escape, and `\frac` arrives as a
 * form feed and "rac".
 */
export const MATH_NOTATION =
  'Write all mathematics in LaTeX between single dollar signs, e.g. $e^{2x}$, $\\frac{x+1}{2}$, $\\sqrt{1-x^2}$, ' +
  '$x \\ge 2$, $\\lim_{x \\to 0} f(x)$, $f: \\mathbb{R} \\to \\mathbb{R}$, a matrix as ' +
  '$\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$. No other markup: no Markdown, no HTML, no code. ' +
  'Inside a JSON string every backslash is written twice.';
