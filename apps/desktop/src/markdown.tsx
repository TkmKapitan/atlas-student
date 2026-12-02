import { useMemo, type ReactNode } from 'react';
import { parseMarkdown, noteSlug, type Block, type BlockStyle, type Inline } from '@atlas/kernel/markdown';
import { MathText } from './math.tsx';
import { t } from './i18n.ts';

/** A paragraph's layout as a style; every value came through the parser's patterns. */
export function blockCss(style: BlockStyle | undefined): React.CSSProperties | undefined {
  if (!style) return undefined;
  return {
    ...(style.align ? { textAlign: style.align } : {}),
    ...(style.line ? { lineHeight: style.line } : {}),
    ...(style.indent > 0 ? { marginLeft: `${style.indent * 2}em` } : {}),
  };
}

/** A span's colour, highlight and size as a style; every value came through the parser's patterns. */
export function spanCss(node: { color: string | null; bg: string | null; size: number | null }): React.CSSProperties {
  return {
    ...(node.color ? { color: node.color } : {}),
    ...(node.bg ? { backgroundColor: node.bg, ...(node.color ? {} : { color: '#1d2230' }) } : {}),
    ...(node.size ? { fontSize: node.size } : {}),
  };
}

/**
 * A note, rendered.
 *
 * Every node becomes a React element, one at a time. Nothing anywhere in this file writes markup
 * from a string — no `dangerouslySetInnerHTML`, no `innerHTML`, no `href` that has not been
 * through the parser's allowlist. That is the whole security argument for the notes feature: a
 * body can arrive from a synced phone or out of a PDF, and the worst a hostile one can do here is
 * display the characters it contains.
 *
 * The parser is the kernel's, so the reader and the link index cannot disagree about what a link
 * is — and the same code will render notes on the phone.
 */
export function Markdown({
  source,
  onOpenNote,
  onOpenTag,
  onToggleTask,
  exists,
  math = false,
}: {
  source: string;
  onOpenNote: (slug: string, label: string) => void;
  onOpenTag: (tag: string) => void;
  /** Absent in a read-only rendering; a checkbox is then shown but not offered. */
  onToggleTask?: (taskIndex: number, checked: boolean) => void;
  /** Whether a name has been written yet, so an unwritten link can be drawn as one. */
  exists?: (slug: string) => boolean;
  /** Draw `$…$` as mathematics (a flashcard); notes show what was typed. */
  math?: boolean;
}) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);

  if (blocks.length === 0) {
    return <p className="muted small">{t('md.nothingYet')}</p>;
  }

  return (
    <div className="rendered">
      <Blocks blocks={blocks} onOpenNote={onOpenNote} onOpenTag={onOpenTag} onToggleTask={onToggleTask} exists={exists} math={math} />
    </div>
  );
}

interface RenderProps {
  onOpenNote: (slug: string, label: string) => void;
  onOpenTag: (tag: string) => void;
  onToggleTask?: ((taskIndex: number, checked: boolean) => void) | undefined;
  exists?: ((slug: string) => boolean) | undefined;
  math?: boolean;
}

/** Headings are numbered as they are rendered, which is what the outline scrolls to. */
function Blocks({ blocks, ...props }: RenderProps & { blocks: readonly Block[] }) {
  let heading = -1;

  return (
    <>
      {blocks.map((block, i) => {
        if (block.kind === 'heading') heading += 1;
        return <BlockView key={i} block={block} headingIndex={heading} {...props} />;
      })}
    </>
  );
}

function BlockView({
  block,
  headingIndex,
  ...props
}: RenderProps & { block: Block; headingIndex: number }) {
  const inline = (nodes: readonly Inline[]): ReactNode => <Inlines nodes={nodes} {...props} />;

  switch (block.kind) {
    case 'heading': {
      const Tag = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[block.level - 1] ?? 'h6';
      return (
        <Tag className="note-heading" id={`note-heading-${headingIndex}`} style={blockCss(block.style)}>
          {inline(block.children)}
        </Tag>
      );
    }

    case 'paragraph':
      return <p style={blockCss(block.style)}>{block.children.length === 0 ? <br /> : inline(block.children)}</p>;

    case 'quote':
      return (
        <blockquote>
          <Blocks blocks={block.blocks} {...props} />
        </blockquote>
      );

    case 'code':
      return (
        <pre className="code-block">
          <code>{block.text}</code>
        </pre>
      );

    case 'rule':
      return <hr />;

    case 'list': {
      const items = block.items.map((item, i) => (
        <li key={i} className={item.checked === null ? undefined : 'check-item'}>
          {item.checked !== null && (
            <input
              type="checkbox"
              checked={item.checked}
              // A checkbox with nothing to write to is shown and not offered: the tick lives in
              // the text, and a box that forgot what it was told is worse than no box.
              disabled={props.onToggleTask === undefined || item.taskIndex === null}
              onChange={(e) => {
                if (item.taskIndex !== null) props.onToggleTask?.(item.taskIndex, e.target.checked);
              }}
            />
          )}
          <Blocks blocks={item.blocks} {...props} />
        </li>
      ));

      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
    }

    case 'table':
      return (
        <div className="table-scroll">
          <table className="note-table">
            <thead>
              <tr>
                {block.header.map((cell, i) => (
                  <th key={i} style={{ textAlign: block.align[i] ?? 'left' }}>
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} style={{ textAlign: block.align[c] ?? 'left' }}>
                      {inline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

function Inlines({ nodes, ...props }: RenderProps & { nodes: readonly Inline[] }) {
  return (
    <>
      {nodes.map((node, i) => (
        <InlineView key={i} node={node} {...props} />
      ))}
    </>
  );
}

function InlineView({ node, ...props }: RenderProps & { node: Inline }) {
  switch (node.kind) {
    case 'text':
      return props.math ? <MathText text={node.text} /> : <>{node.text}</>;

    case 'strong':
      return (
        <strong>
          <Inlines nodes={node.children} {...props} />
        </strong>
      );

    case 'em':
      return (
        <em>
          <Inlines nodes={node.children} {...props} />
        </em>
      );

    case 'strike':
      return (
        <s>
          <Inlines nodes={node.children} {...props} />
        </s>
      );

    case 'underline':
      return <u><Inlines nodes={node.children} {...props} /></u>;

    case 'color':
      return <span className={`note-color note-${node.color}`}><Inlines nodes={node.children} {...props} /></span>;

    case 'style':
      return (
        <span style={spanCss(node)} className={node.note ? 'note-comment' : undefined} title={node.note ?? undefined}>
          <Inlines nodes={node.children} {...props} />
        </span>
      );

    case 'mark':
      return (
        <mark>
          <Inlines nodes={node.children} {...props} />
        </mark>
      );

    case 'code':
      return <code className="inline-code">{node.text}</code>;

    case 'wikiLink': {
      const slug = noteSlug(node.target);
      const written = props.exists?.(slug) ?? true;
      return (
        <button
          type="button"
          className={`wiki-link${written ? '' : ' unwritten'}`}
          title={written ? node.target : t('md.notWritten', { target: node.target })}
          onClick={() => props.onOpenNote(slug, node.target)}
        >
          {node.label}
        </button>
      );
    }

    case 'link':
      // The href has already been through the parser's allowlist; noopener because a note can
      // link anywhere and a linked page has no business reaching back into this window.
      return (
        <a href={node.href} target="_blank" rel="noreferrer noopener">
          {node.label}
        </a>
      );

    case 'image':
      return <img className="note-image" src={node.src} alt={node.alt} loading="lazy" />;

    case 'tag':
      return (
        <button type="button" className="tag-chip" onClick={() => props.onOpenTag(node.name)}>
          #{node.name}
        </button>
      );
  }
}
