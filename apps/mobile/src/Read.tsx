import { useMemo, useState } from 'react';
import { parseMarkdown, inlineText, type Block, type BlockStyle, type Inline } from '@atlas/kernel/markdown';
import { t } from '../../desktop/src/i18n.ts';

/** Layout and span styles; every value came through the kernel parser's patterns. */
function blockCss(style: BlockStyle | undefined): React.CSSProperties | undefined {
  if (!style) return undefined;
  return {
    ...(style.align ? { textAlign: style.align } : {}),
    ...(style.line ? { lineHeight: style.line } : {}),
    ...(style.indent > 0 ? { marginLeft: `${style.indent * 2}em` } : {}),
  };
}

/**
 * The notes, on a bus.
 *
 * Read-only, and deliberately so: writing happens at the desk, where the book is. What the phone
 * is for is the twenty minutes between home and the campus, which is the most reliably
 * wasted study time a commuting student has.
 *
 * The same parser as the desktop, so a note looks like itself in both places. The renderer is not
 * the same one, and the difference is the point: images in a note are clips served by the desk,
 * and the desk is not reachable from a bus — so they are named rather than shown as broken
 * pictures, and a wiki-link opens the note it names instead of pretending to be a link to a page.
 */
export interface PhoneNote {
  id: string;
  title: string;
  body: string;
  tags: string[];
  updatedAt: string;
}

export function Read({
  notes, onEdit, onNew,
}: {
  notes: readonly PhoneNote[];
  /** Given when notes can be written here (the desk is reached through the phone's door). */
  onEdit?: (note: PhoneNote) => void;
  onNew?: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const open = notes.find((note) => note.id === openId) ?? null;

  const shown = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase('tr');
    if (!needle) return notes;
    return notes.filter(
      (note) =>
        note.title.toLocaleLowerCase('tr').includes(needle) ||
        note.body.toLocaleLowerCase('tr').includes(needle),
    );
  }, [notes, search]);

  const byTitle = useMemo(() => {
    const map = new Map<string, PhoneNote>();
    for (const note of notes) map.set(note.title.toLocaleLowerCase('tr'), note);
    return map;
  }, [notes]);

  if (open) {
    return (
      <section className="card">
        <button className="btn small" onClick={() => setOpenId(null)}>
          {t('m_read.notes')}
        </button>
        <div className="row" style={{ marginTop: 8 }}>
          <h2 style={{ margin: 0 }}>{open.title}</h2>
          <span className="spacer" />
          {onEdit && <button className="btn small" onClick={() => onEdit(open)}>{t('m_read.edit')}</button>}
        </div>
        <Rendered
          source={open.body}
          onOpen={(title) => {
            const target = byTitle.get(title.toLocaleLowerCase('tr'));
            if (target) setOpenId(target.id);
          }}
        />
      </section>
    );
  }

  return (
    <section className="card">
      <div className="row">
        <h2 style={{ margin: 0 }}>{t('m_read.notes_2')}</h2>
        <span className="spacer" />
        {onNew && <button className="btn small primary" onClick={onNew}>{t('m_read.new_note')}</button>}
      </div>
      {notes.length === 0 ? (
        <p className="small muted">{t('m_read.nothing_here_yet_notes_arrive')}</p>
      ) : (
        <>
          <input
            className="input"
            placeholder={t('m_read.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ul className="notes">
            {shown.map((note) => (
              <li key={note.id}>
                <button className="note-row" onClick={() => setOpenId(note.id)}>
                  <strong>{note.title}</strong>
                  <span className="muted small">{preview(note.body)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function preview(body: string): string {
  const text = inlineText(
    parseMarkdown(body).flatMap((block) =>
      block.kind === 'paragraph' || block.kind === 'heading' ? [...block.children] : [],
    ),
  );
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * The note itself.
 *
 * Every node becomes an element; nothing here builds markup from a string. The note may have been
 * written on another device and travelled over a network to get here, and this is the last thing
 * between that text and the screen.
 */
function Rendered({ source, onOpen }: { source: string; onOpen: (title: string) => void }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <div className="note-body">
      <Blocks blocks={blocks} onOpen={onOpen} />
    </div>
  );
}

function Blocks({ blocks, onOpen }: { blocks: readonly Block[]; onOpen: (title: string) => void }) {
  return (
    <>
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} onOpen={onOpen} />
      ))}
    </>
  );
}

function BlockView({ block, onOpen }: { block: Block; onOpen: (title: string) => void }) {
  switch (block.kind) {
    case 'heading':
      return <h3 style={blockCss(block.style)}>{<Inlines nodes={block.children} onOpen={onOpen} />}</h3>;
    case 'paragraph':
      return <p style={blockCss(block.style)}>{block.children.length === 0 ? <br /> : <Inlines nodes={block.children} onOpen={onOpen} />}</p>;
    case 'quote':
      return (
        <blockquote>
          <Blocks blocks={block.blocks} onOpen={onOpen} />
        </blockquote>
      );
    case 'code':
      return (
        <pre>
          <code>{block.text}</code>
        </pre>
      );
    case 'rule':
      return <hr />;
    case 'list': {
      const items = block.items.map((item, i) => (
        <li key={i}>
          {item.checked !== null && <span className="box">{item.checked ? '☑' : '☐'}</span>}
          <Blocks blocks={item.blocks} onOpen={onOpen} />
        </li>
      ));
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case 'table':
      return (
        <div className="scroll-x">
          <table>
            <tbody>
              {[block.header, ...block.rows].map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>
                      <Inlines nodes={cell} onOpen={onOpen} />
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

function Inlines({ nodes, onOpen }: { nodes: readonly Inline[]; onOpen: (title: string) => void }) {
  return (
    <>
      {nodes.map((node, i) => (
        <InlineView key={i} node={node} onOpen={onOpen} />
      ))}
    </>
  );
}

function InlineView({ node, onOpen }: { node: Inline; onOpen: (title: string) => void }) {
  switch (node.kind) {
    case 'text':
      return <>{node.text}</>;
    case 'strong':
      return (
        <strong>
          <Inlines nodes={node.children} onOpen={onOpen} />
        </strong>
      );
    case 'em':
      return (
        <em>
          <Inlines nodes={node.children} onOpen={onOpen} />
        </em>
      );
    case 'strike':
      return (
        <s>
          <Inlines nodes={node.children} onOpen={onOpen} />
        </s>
      );
    case 'underline':
      return <u><Inlines nodes={node.children} onOpen={onOpen} /></u>;
    case 'color':
      return <span className={`note-color note-${node.color}`}><Inlines nodes={node.children} onOpen={onOpen} /></span>;
    case 'style':
      return (
        <span
          style={{ ...(node.color ? { color: node.color } : {}), ...(node.bg ? { backgroundColor: node.bg, ...(node.color ? {} : { color: '#1d2230' }) } : {}), ...(node.size ? { fontSize: node.size } : {}) }}
          title={node.note ?? undefined}
        >
          <Inlines nodes={node.children} onOpen={onOpen} />
        </span>
      );
    case 'mark':
      return (
        <mark>
          <Inlines nodes={node.children} onOpen={onOpen} />
        </mark>
      );
    case 'code':
      return <code>{node.text}</code>;
    case 'wikiLink':
      return (
        <button className="link" onClick={() => onOpen(node.target)}>
          {node.label}
        </button>
      );
    case 'link':
      return (
        <a href={node.href} target="_blank" rel="noreferrer noopener">
          {node.label}
        </a>
      );
    case 'image':
      // The picture lives on the desk. Saying so is more use than a broken image on a bus.
      return <span className="missing">{t('m_read.atTheDesk', { alt: node.alt || t('m_read.clip') })}</span>;
    case 'tag':
      return <span className="tag">#{node.name}</span>;
  }
}
