/**
 * One search over everything the student has: topics, notes, files, the words on the pages of
 * those files, and cards.
 *
 * "Where did the lecturer define the Wronskian?" is a question about the pages of six PDFs, and
 * until this existed the only way to answer it was to open each and press Ctrl+F. The pages'
 * text is already here — the text layer, or the reading made of a scanned page — so it is asked
 * directly, and the answer opens the file at that page.
 *
 * Plain substring matching with LIKE, the pattern always a bound parameter with its wildcards
 * escaped. A single student's library is a few thousand pages; an index would be machinery for a
 * problem this does not have.
 */

import { clozeFront } from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { plainText, parseMarkdown } from '@atlas/kernel';

export type SearchKind = 'topic' | 'note' | 'file' | 'page' | 'card';

export interface SearchHit {
  readonly kind: SearchKind;
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly nodeId: string | null;
  readonly documentId: string | null;
  readonly page: number | null;
}

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/** The words around the first place the query appears, on one line. */
function snippet(text: string, query: string, span = 70): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.toLocaleLowerCase('tr').indexOf(query.toLocaleLowerCase('tr'));
  const lower = at === -1 ? flat.toLowerCase().indexOf(query.toLowerCase()) : at;
  if (lower === -1) return flat.slice(0, span * 2);
  const from = Math.max(0, lower - span);
  const to = Math.min(flat.length, lower + query.length + span);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to)}${to < flat.length ? '…' : ''}`;
}

export function searchAll(app: AtlasApp, raw: unknown): { query: string; hits: SearchHit[] } {
  const query = (typeof raw === 'string' ? raw : '').trim().slice(0, 80);
  if (query.length < 2) return { query, hits: [] };
  const like = `%${escapeLike(query)}%`;
  const hits: SearchHit[] = [];

  for (const row of app.store.db.all<{ id: string; label: string; code: string | null; course: string | null; week_no: number | null }>(
    `SELECT n.id, n.label, c.code, c.title AS course,
            (SELECT MIN(t.week_no) FROM node_topic_link l JOIN syllabus_topic t ON t.id = l.topic_id WHERE l.node_id = n.id) AS week_no
       FROM kg_node n LEFT JOIN course c ON c.id = n.course_id
      WHERE n.deleted_at IS NULL AND n.label LIKE ? ESCAPE '\\'
      ORDER BY week_no LIMIT 8`,
    [like],
  )) {
    hits.push({
      kind: 'topic',
      id: row.id,
      title: row.label,
      detail: [row.code ?? row.course, row.week_no !== null ? `week ${row.week_no}` : null].filter(Boolean).join(' · '),
      nodeId: row.id,
      documentId: null,
      page: null,
    });
  }

  for (const row of app.store.db.all<{ id: string; title: string; body: string | null }>(
    `SELECT id, title, body FROM note
      WHERE deleted_at IS NULL AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')
      ORDER BY updated_at DESC LIMIT 6`,
    [like, like],
  )) {
    const body = plainText(parseMarkdown(row.body ?? ''));
    hits.push({ kind: 'note', id: row.id, title: row.title, detail: snippet(body, query, 50), nodeId: null, documentId: null, page: null });
  }

  for (const row of app.store.db.all<{ id: string; filename: string; code: string | null; page_count: number | null }>(
    `SELECT d.id, d.filename, c.code, d.page_count FROM document d LEFT JOIN course c ON c.id = d.course_id
      WHERE d.deleted_at IS NULL AND d.filename LIKE ? ESCAPE '\\'
      ORDER BY d.created_at DESC LIMIT 6`,
    [like],
  )) {
    hits.push({
      kind: 'file',
      id: row.id,
      title: row.filename,
      detail: [row.code, row.page_count ? `${row.page_count} pages` : null].filter(Boolean).join(' · '),
      nodeId: null,
      documentId: row.id,
      page: null,
    });
  }

  // The words on the pages: the text layer, or what a scanned page was read as.
  const seen = new Set<string>();
  for (const row of app.store.db.all<{ document_id: string; page_no: number; filename: string; code: string | null; text: string | null }>(
    `SELECT p.document_id, p.page_no, d.filename, c.code,
            CASE WHEN p.text_layer LIKE ? ESCAPE '\\' THEN p.text_layer
                 ELSE (SELECT o.text FROM ocr_result o WHERE o.document_page_id = p.id AND o.deleted_at IS NULL AND o.text LIKE ? ESCAPE '\\' ORDER BY o.created_at DESC LIMIT 1)
            END AS text
       FROM document_page p
       JOIN document d ON d.id = p.document_id AND d.deleted_at IS NULL
       LEFT JOIN course c ON c.id = d.course_id
      WHERE p.deleted_at IS NULL
        AND (p.text_layer LIKE ? ESCAPE '\\'
             OR EXISTS (SELECT 1 FROM ocr_result o WHERE o.document_page_id = p.id AND o.deleted_at IS NULL AND o.text LIKE ? ESCAPE '\\'))
      ORDER BY d.created_at DESC, p.page_no LIMIT 40`,
    [like, like, like, like],
  )) {
    // At most three pages of one file, so one long book does not fill the list.
    const perFile = [...seen].filter((k) => k.startsWith(`${row.document_id}:`)).length;
    if (perFile >= 3 || hits.filter((h) => h.kind === 'page').length >= 12) continue;
    seen.add(`${row.document_id}:${row.page_no}`);
    hits.push({
      kind: 'page',
      id: `${row.document_id}:${row.page_no}`,
      title: `${row.filename} — p. ${row.page_no}`,
      detail: snippet(row.text ?? '', query),
      nodeId: null,
      documentId: row.document_id,
      page: row.page_no,
    });
  }

  for (const row of app.store.db.all<{ id: string; front: string; back_text: string | null }>(
    `SELECT id, front, back_text FROM card
      WHERE deleted_at IS NULL AND (front LIKE ? ESCAPE '\\' OR back_text LIKE ? ESCAPE '\\')
      ORDER BY updated_at DESC LIMIT 5`,
    [like, like],
  )) {
    hits.push({ kind: 'card', id: row.id, title: clozeFront(row.front), detail: snippet(row.back_text ?? '', query, 50), nodeId: null, documentId: null, page: null });
  }

  return { query, hits };
}
