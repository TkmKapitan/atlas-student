import { Fragment, useMemo, type ReactNode } from 'react';
import { parseMathText, type MathNode, type OverMark } from '@atlas/kernel/math-text';
import { tidyQuestion } from '@atlas/kernel/question-text';

/**
 * Text with mathematics in it, drawn as mathematics: `e^{2x}` as e²ˣ, `\frac{1}{2}` as a fraction,
 * a `pmatrix` as a matrix.
 *
 * The kernel turns the text into nodes and every node becomes an element here, one at a time — no
 * markup is ever built from the string, so whatever a model wrote can only display the characters
 * in it. The same rule as the notes renderer.
 */
export function MathText({ text, className, question }: { text: string | null | undefined; className?: string; question?: boolean }) {
  // A question is laid out as a paper sets it: each part on its own line, no words run together.
  const nodes = useMemo(() => parseMathText(question ? tidyQuestion(text) : text ?? '', { marked: true }), [text, question]);
  if (!text) return null;
  return (
    <span className={className ? `math ${className}` : 'math'} style={question ? { whiteSpace: 'pre-line' } : undefined}>
      {draw(nodes)}
    </span>
  );
}

/** Combining marks, for a single letter: v⃗, x̂, ñ, ẋ. */
const COMBINING: Readonly<Record<Exclude<OverMark, 'bar'>, string>> = { vec: '⃗', hat: '̂', tilde: '̃', dot: '̇' };
const MARK_ABOVE: Readonly<Record<Exclude<OverMark, 'bar'>, string>> = { vec: '→', hat: '^', tilde: '~', dot: '·' };

/** Where a piece of text sits: inside mathematics, inside a script, beside a script. */
interface Ctx {
  readonly expr: boolean;
  readonly script: boolean;
}
const PLAIN: Ctx = { expr: false, script: false };

/** Signs that make a lone letter beside them a variable: "y = a x", "a > 0", "x-axis". */
const OPS = new Set([...'=+−-<>≤≥≠≈×·÷±∓/^∈∉⊂⊆→⇒']);
/** Marks written straight after a variable: x², a₁, f′. */
const MARKS = new Set([...'²³¹⁰⁴⁵⁶⁷⁸⁹ⁿⁱ₀₁₂₃₄₅₆₇₈₉′\'']);
/** Two-letter words that are not two variables: "if", "or", "ln". */
const UPRIGHT_PAIRS = new Set(['if', 'or', 'in', 'on', 'to', 'is', 'as', 'by', 'of', 'at', 'an', 'be', 'we', 'ln', 'lg', 'tr', 'id', 'Im', 'Re', 've', 'ya', 'ki', 'de', 'da']);
const LETTER = /[A-Za-zα-ωϑϕϵϱς]/;

/**
 * A chemical formula or an ion — H2O, CO₂, C6H12O6, 6O2, K+, B12 — keeps its letters upright, as
 * chemists write it: they are element symbols, not variables.
 */
const FORMULA_CHAR = /[A-Za-z0-9₀-₉]/;
const FORMULA = /^[\d₀-₉]*(?:[A-Z][a-z]?[\d₀-₉]*){2,}[+\-−⁺⁻]?$|^[\d₀-₉]*[A-Z][a-z]?[\d₀-₉]+[+\-−⁺⁻]?$|^[A-Z][a-z]?[+\-−⁺⁻]$/;

function inFormula(text: string, i: number): boolean {
  // A formula is short; looking no further than this keeps a long run of text cheap.
  const reach = 24;
  let a = i;
  let b = i + 1;
  while (a > 0 && i - a < reach && FORMULA_CHAR.test(text[a - 1]!)) a--;
  while (b < text.length && b - i < reach && FORMULA_CHAR.test(text[b]!)) b++;
  if ((a > 0 && FORMULA_CHAR.test(text[a - 1]!)) || (b < text.length && FORMULA_CHAR.test(text[b]!))) return false;
  if (/[+\-−⁺⁻]/.test(text[b] ?? '') && !FORMULA_CHAR.test(text[b + 1] ?? '')) b++;
  return FORMULA.test(text.slice(a, b));
}

/** A capital joined to a word by a hyphen is part of a name — "T-cell", "X-ray", "anti-B" — not a variable ("x-axis" still is). */
function inCompound(text: string, i: number): boolean {
  if (!/[A-Z]/.test(text[i] ?? '')) return false;
  const letter = (ch: string | undefined): boolean => ch !== undefined && /\p{L}/u.test(ch);
  return (text[i + 1] === '-' && letter(text[i + 2]) && letter(text[i + 3])) || (text[i - 1] === '-' && letter(text[i - 2]) && letter(text[i - 3]));
}

const variable = (key: number, letter: string): ReactNode => <i key={key} className="m-var">{letter}</i>;

/**
 * Letters set as mathematics sets them. Between dollar signs every lone letter is a variable and
 * slanted, and a function's name (sin, log) or a word (\text{if}) stays upright. In plain text a
 * lone letter is slanted only where the text around it says it is a variable — a sign beside it
 * ("y = a x² + c", "when a > 0"), a number before it (3x), a mark after it (x²), a script or a
 * bracket of arguments ("f(x)") — so the "a" of "a parabola" stays a word.
 */
function letters(text: string, ctx: Ctx, beforeScript: boolean, afterScript: boolean): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  const flush = (to: number) => {
    if (to > last) out.push(text.slice(last, to));
  };
  if (ctx.expr) {
    for (const m of text.matchAll(/[A-Za-zα-ωϑϕϵϱς]+/g)) {
      const run = m[0];
      if (run.length > 2 || (run.length === 2 && UPRIGHT_PAIRS.has(run))) continue;
      flush(m.index);
      [...run].forEach((ch, k) => out.push(variable(m.index * 4 + k, ch)));
      last = m.index + run.length;
    }
  } else {
    if (ctx.script && /^[A-Za-z]$/.test(text.trim())) return variable(0, text);
    for (const m of text.matchAll(/(?<![\p{L}_'’])[A-Za-z](?![\p{L}_'’])/gu)) {
      const i = m.index;
      const j = i + 1;
      const before = text.slice(0, i).trimEnd().slice(-1);
      const after = text.slice(j).trimStart().slice(0, 1);
      const call = text[j] === '(' && /^\([A-Za-z0-9]{1,3}(?:,\s?[A-Za-z0-9]{1,3})*\)/.test(text.slice(j));
      const argument = text[i - 1] === '(' && i >= 2 && /[A-Za-z]/.test(text[i - 2] ?? '') && !LETTER.test(text[i - 3] ?? '') && (text[j] === ')' || text[j] === ',');
      const slanted =
        OPS.has(before) || OPS.has(after) || /\d/.test(text[i - 1] ?? '') || MARKS.has(text[j] ?? '') ||
        call || argument || (j === text.length && afterScript) || (i === 0 && beforeScript);
      if (!slanted || inFormula(text, i) || inCompound(text, i)) continue;
      flush(i);
      out.push(variable(i, m[0]));
      last = j;
    }
  }
  if (out.length === 0) return text;
  flush(text.length);
  return out;
}

function draw(nodes: readonly MathNode[], ctx: Ctx = PLAIN): ReactNode {
  return nodes.map((node, i) => {
    const prev = nodes[i - 1];
    const next = nodes[i + 1];
    const scripted = (n: MathNode | undefined) => n !== undefined && (n.kind === 'sup' || n.kind === 'sub');
    return <Fragment key={i}>{drawOne(node, ctx, scripted(prev) || prev?.kind === 'frac', scripted(next))}</Fragment>;
  });
}

function drawOne(node: MathNode, ctx: Ctx, beforeScript = false, afterScript = false): ReactNode {
  const inScript: Ctx = { ...ctx, script: true };
  switch (node.kind) {
    case 'text':
      return letters(node.text, ctx, beforeScript, afterScript);
    case 'expr':
      return <span className="m-expr">{draw(node.body, { expr: true, script: false })}</span>;
    case 'sup':
      return <sup>{draw(node.body, inScript)}</sup>;
    case 'sub':
      return <sub>{draw(node.body, inScript)}</sub>;
    case 'frac':
      return (
        <span className="m-frac">
          <span className="m-num">{draw(node.num, ctx)}</span>
          <span className="m-den">{draw(node.den, ctx)}</span>
        </span>
      );
    case 'sqrt':
      return (
        <span className="m-sqrt">
          {node.index && <sup className="m-index">{draw(node.index, ctx)}</sup>}√<span className="m-rad">{draw(node.body, ctx)}</span>
        </span>
      );
    case 'over': {
      if (node.mark === 'bar') return <span className="m-overline">{draw(node.body, ctx)}</span>;
      const only = node.body.length === 1 && node.body[0]?.kind === 'text' && [...node.body[0].text].length === 1 ? node.body[0].text : null;
      if (only !== null) return `${only}${COMBINING[node.mark]}`;
      return (
        <span className="m-over">
          <span className="m-mark">{MARK_ABOVE[node.mark]}</span>
          <span>{draw(node.body, ctx)}</span>
        </span>
      );
    }
    case 'matrix': {
      const columns = Math.max(1, ...node.rows.map((r) => r.length));
      return (
        <span className={`m-matrix m-d-${node.delim}`}>
          {node.delim !== 'none' && (
            node.delim === 'brace'
              ? <span className="m-brace" style={{ fontSize: `${Math.max(1, node.rows.length) * 1.15}em` }}>{'{'}</span>
              : <span className="m-delim m-open" />
          )}
          <span className={`m-grid${node.align === 'left' ? ' m-left' : ''}`} style={{ gridTemplateColumns: `repeat(${columns}, auto)` }}>
            {node.rows.flatMap((row, r) =>
              Array.from({ length: columns }, (_, c) => <span key={`${r}-${c}`}>{draw(row[c] ?? [], ctx)}</span>),
            )}
          </span>
          {node.delim !== 'none' && !node.openOnly && (
            node.delim === 'brace'
              ? <span className="m-brace" style={{ fontSize: `${Math.max(1, node.rows.length) * 1.15}em` }}>{'}'}</span>
              : <span className="m-delim m-close" />
          )}
        </span>
      );
    }
  }
}
