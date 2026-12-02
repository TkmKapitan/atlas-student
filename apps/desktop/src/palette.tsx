import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type SearchHit } from './api.ts';
import { MathText } from './math.tsx';
import { t, type Key } from './i18n.ts';

/**
 * Ctrl+K: go anywhere, find anything.
 *
 * Twenty-odd screens behind a folding menu is a lot to remember. This is one box that knows them
 * all, and that searches what the student actually has — topics, notes, files, the words on the
 * pages of those files, and cards — and opens the thing found where it is used: a topic in Study,
 * a page in the reader at that page.
 */

export interface PaletteScreen {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  /** Other words someone might type for it. */
  readonly also?: string;
}

export type PaletteChoice =
  | { kind: 'screen'; id: string }
  | { kind: 'hit'; hit: SearchHit };

const KIND_LABEL: Record<SearchHit['kind'], Key> = {
  topic: 'palette.kind.topic',
  note: 'palette.kind.note',
  file: 'palette.kind.file',
  page: 'palette.kind.page',
  card: 'palette.kind.card',
};

export function Palette({
  screens, onChoose, onClose,
}: {
  screens: readonly PaletteScreen[];
  onChoose: (choice: PaletteChoice) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [at, setAt] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const needle = query.trim().toLocaleLowerCase('tr');
  const matchedScreens = useMemo(
    () =>
      needle.length === 0
        ? screens
        : screens.filter((s) => `${s.label} ${s.group} ${s.also ?? ''}`.toLocaleLowerCase('tr').includes(needle)),
    [screens, needle],
  );

  useEffect(() => {
    if (needle.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let live = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .search(query.trim())
        .then((found) => {
          if (live) setHits(found.hits);
        })
        .catch(() => {
          if (live) setHits([]);
        })
        .finally(() => {
          if (live) setSearching(false);
        });
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, needle]);

  const rows: { key: string; choice: PaletteChoice; kind: string; title: string; detail: string }[] = [
    ...matchedScreens.map((s) => ({ key: `s:${s.id}`, choice: { kind: 'screen' as const, id: s.id }, kind: 'Go to', title: s.label, detail: s.group })),
    ...hits.map((h) => ({ key: `${h.kind}:${h.id}`, choice: { kind: 'hit' as const, hit: h }, kind: t(KIND_LABEL[h.kind]), title: h.title, detail: h.detail })),
  ];
  const index = Math.min(at, Math.max(0, rows.length - 1));

  useEffect(() => setAt(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label={t('palette.aria')}>
        <input
          autoFocus
          className="palette-input"
          value={query}
          maxLength={80}
          placeholder={t('palette.placeholder')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setAt(Math.min(rows.length - 1, index + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setAt(Math.max(0, index - 1));
            } else if (e.key === 'Enter' && rows[index]) {
              e.preventDefault();
              onChoose(rows[index].choice);
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {rows.length === 0 ? (
            <div className="palette-empty">{searching ? t('palette.searching') : needle.length < 2 ? t('palette.typeTwoLetters') : t('palette.nothingFound')}</div>
          ) : (
            rows.map((row, i) => (
              <button
                key={row.key}
                className="palette-row"
                data-active={i === index}
                onMouseEnter={() => setAt(i)}
                onClick={() => onChoose(row.choice)}
              >
                <span className="palette-kind">{row.kind}</span>
                <span className="palette-main">
                  <span className="palette-title"><MathText text={row.title.length > 140 ? `${row.title.slice(0, 140)}…` : row.title} /></span>
                  {row.detail && <span className="palette-detail">{row.detail}</span>}
                </span>
              </button>
            ))
          )}
        </div>
        <div className="palette-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> choose</span>
          <span><kbd>Enter</kbd> open</span>
          <span><kbd>Esc</kbd> close</span>
          <span className="spacer" />
          <span>{searching ? 'searching…' : hits.length > 0 ? `${hits.length} found` : ''}</span>
        </div>
      </div>
    </div>
  );
}
