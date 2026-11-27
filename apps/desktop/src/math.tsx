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
  const nodes = useMemo(() => parseMathText(question ? tidyQuestion(text) : text ?? ''), [text, question]);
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

function draw(nodes: readonly MathNode[]): ReactNode {
  return nodes.map((node, i) => <Fragment key={i}>{drawOne(node)}</Fragment>);
}

function drawOne(node: MathNode): ReactNode {
  switch (node.kind) {
    case 'text':
      return node.text;
    case 'sup':
      return <sup>{draw(node.body)}</sup>;
    case 'sub':
      return <sub>{draw(node.body)}</sub>;
    case 'frac':
      return (
        <span className="m-frac">
          <span className="m-num">{draw(node.num)}</span>
          <span className="m-den">{draw(node.den)}</span>
        </span>
      );
    case 'sqrt':
      return (
        <span className="m-sqrt">
          {node.index && <sup className="m-index">{draw(node.index)}</sup>}√<span className="m-rad">{draw(node.body)}</span>
        </span>
      );
    case 'over': {
      if (node.mark === 'bar') return <span className="m-overline">{draw(node.body)}</span>;
      const only = node.body.length === 1 && node.body[0]?.kind === 'text' && [...node.body[0].text].length === 1 ? node.body[0].text : null;
      if (only !== null) return `${only}${COMBINING[node.mark]}`;
      return (
        <span className="m-over">
          <span className="m-mark">{MARK_ABOVE[node.mark]}</span>
          <span>{draw(node.body)}</span>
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
              Array.from({ length: columns }, (_, c) => <span key={`${r}-${c}`}>{draw(row[c] ?? [])}</span>),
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
