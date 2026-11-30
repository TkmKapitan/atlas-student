/**
 * Notes as a graph (§39, §46).
 *
 * The reason ATLAS grows a note-taking application rather than telling the student to use one is
 * that a note in another program is a note about nothing in particular. Here a note can be
 * attached to the page of the textbook it came from, and to the topic in the knowledge graph it
 * is about — which means the system can answer questions no notes app can: *which topics have
 * been read about and never practised*, and *which notes were written before a foundation was
 * repaired and may now be wrong*.
 *
 * The engine is deliberately small. Wiki-links are parsed, the graph is built, and three
 * structural facts fall out of it: what links here, what is written about but never revisited,
 * and what is referred to but has never been written. Everything else — search, storage,
 * clipping a region out of a page — is the service layer's problem, because none of it is a
 * decision that needs to be reproducible.
 *
 * Pure: no IO, no clock. A link is text.
 */

import { rationale, type Rationale } from '@atlas/contracts';
import { NOTE_STUB_LENGTH } from './constants.ts';
import { parseMarkdown, plainText, noteSlug, type Block, type Inline } from './markdown.ts';

/**
 * A reference from one note to another, `[[like this]]`.
 *
 * Obsidian's syntax rather than Markdown's, because a wiki-link names a *thing* while a Markdown
 * link names a location — and a link to a note that has not been written yet is the single most
 * useful feature of this style. It records the intention to write it.
 */
const LINK_PATTERN = /\[\[([^\]|\n]{1,120})(?:\|([^\]\n]{1,120}))?\]\]/g;

export interface ParsedLink {
  /** What was written between the brackets, trimmed. */
  readonly target: string;
  /** The text shown, when the link had an alias after a pipe. */
  readonly label: string;
}

/**
 * Every wiki-link in a note body, in order, without duplicates.
 *
 * Code fences are skipped. A student writing about arrays will type `arr[[i]]` sooner or later,
 * and silently turning that into a link to a note called "i" produces a graph full of ghosts
 * that are impossible to explain afterwards.
 */
export function parseLinks(body: string): ParsedLink[] {
  const seen = new Set<string>();
  const out: ParsedLink[] = [];

  eachInline(parseMarkdown(body), (node) => {
    if (node.kind !== 'wikiLink') return;
    const key = node.target.toLocaleLowerCase('tr');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ target: node.target, label: node.label });
  });

  return out;
}

/**
 * Every inline node in a document, in reading order.
 *
 * Links and tags are read out of the parsed document rather than found again with a regular
 * expression, so that the index and the rendering cannot disagree about what is a link. When
 * they disagree the failure is silent and maddening: the note shows a tag the graph has never
 * heard of, or "what links here" lists something the reader does not display.
 */
function eachInline(blocks: readonly Block[], visit: (node: Inline) => void): void {
  const inline = (nodes: readonly Inline[]): void => {
    for (const node of nodes) {
      visit(node);
      if (node.kind === 'strong' || node.kind === 'em' || node.kind === 'strike' || node.kind === 'mark') {
        inline(node.children);
      }
    }
  };

  for (const block of blocks) {
    switch (block.kind) {
      case 'heading':
      case 'paragraph':
        inline(block.children);
        break;
      case 'quote':
        eachInline(block.blocks, visit);
        break;
      case 'list':
        for (const item of block.items) eachInline(item.blocks, visit);
        break;
      case 'table':
        for (const row of [block.header, ...block.rows]) for (const cell of row) inline(cell);
        break;
      case 'code':
      case 'rule':
        break;
    }
  }
}

/**
 * The `#tags` in a note, deduplicated, in the order they first appear.
 *
 * Tags and links do different jobs and a notebook wants both. A link says *this note is about
 * that thing*; a tag says *this note belongs to that pile* — `#exam`, `#proof`, `#weak`. The
 * second is how a student finds everything they marked as shaky the week before a final, which
 * no amount of linking gives them.
 */
export function parseTags(body: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  eachInline(parseMarkdown(body), (node) => {
    if (node.kind !== 'tag') return;
    const key = node.name.toLocaleLowerCase('tr');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(node.name);
  });

  return out;
}

/**
 * Whether an offset falls inside one of the masked intervals, walking them with a cursor.
 *
 * The intervals and the offsets both arrive in document order, so each interval is visited once.
 * Scanning the whole array for every match was quadratic: a body of twenty thousand links held
 * the core for seconds on a rename or a link-mention.
 */
function maskWalker(masked: readonly [number, number][]): (at: number) => boolean {
  const spans = [...masked].sort((a, b) => a[0] - b[0]);
  let cursor = 0;
  return (at) => {
    while (cursor < spans.length && (spans[cursor]?.[1] ?? 0) <= at) cursor += 1;
    const span = spans[cursor];
    return span !== undefined && at >= span[0] && at < span[1];
  };
}

/**
 * Point every link to one note at its new name.
 *
 * A rename that leaves `[[Limitler]]` behind everywhere breaks the student's own graph: the note
 * is still there, six notes still mean to point at it, and all six now show as links to something
 * unwritten. So the rename rewrites them — and says how many it touched, because this is the one
 * place the program edits sentences somebody else wrote, and doing that silently is how a tool
 * loses trust.
 *
 * Links inside code are left alone. `arr[[i]]` in a fence is not a reference to a note, and a
 * rename that rewrites a line of somebody's code has done real damage.
 */
export function rewriteLinks(body: string, fromSlug: string, toTitle: string): string {
  const masked: [number, number][] = [];
  for (const block of body.matchAll(/```[\s\S]*?```|`[^`\n]*`/g)) {
    if (block.index === undefined) continue;
    masked.push([block.index, block.index + block[0].length]);
  }
  const inCode = maskWalker(masked);

  return body.replace(LINK_PATTERN, (whole, target: string, alias: string | undefined, offset: number) => {
    if (inCode(offset)) return whole;
    if (noteSlug(target.trim()) !== fromSlug) return whole;
    return alias === undefined ? `[[${toTitle}]]` : `[[${toTitle}|${alias}]]`;
  });
}

/** Replace every wiki-link with its display text — for search, previews and word counts. */
export function stripLinks(body: string): string {
  return body.replace(LINK_PATTERN, (_, target: string, alias?: string) =>
    (alias ?? target).trim(),
  );
}

/** The first line or so, for a list that has to show what a note is about. */
export function stub(body: string): string {
  // The words as they read: no `**`, no `{color=…}`, no `![clip](…)` in a list of notes.
  const text = plainText(parseMarkdown(body))
    .replace(/\s+/g, ' ')
    .trim();
  return text.length <= NOTE_STUB_LENGTH ? text : `${text.slice(0, NOTE_STUB_LENGTH - 1).trimEnd()}…`;
}

// --- the graph ---------------------------------------------------------------

export interface NoteRef {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly body: string;
  /** The knowledge-graph topic this note is about, when it has one. */
  readonly nodeId: string | null;
}

export interface NoteEdge {
  readonly fromId: string;
  readonly fromSlug: string;
  /** The slug written between the brackets, whether or not a note exists for it. */
  readonly toSlug: string;
  /** Null when nothing has been written under that name yet. */
  readonly toId: string | null;
  readonly label: string;
}

/**
 * A dot in the picture: a note, or a name something links to that has not been written.
 *
 * Unwritten names are nodes rather than being left out, because leaving them out would hide the
 * most interesting thing on the map — the places the student's own writing points at and has not
 * gone yet. They are given an id of their own so a drawing can address them without pretending
 * they are notes.
 */
export interface NoteNode {
  /** The note's id, or `wanted:<slug>` for a name nothing has been written under. */
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly existing: boolean;
  readonly tags: readonly string[];
  /** Links in and out. What decides how big the dot is drawn. */
  readonly degree: number;
}

/** The id a not-yet-written name is drawn under. */
export const wantedId = (slug: string): string => `wanted:${slug}`;

export interface NoteGraph {
  readonly nodes: readonly NoteNode[];
  readonly edges: readonly NoteEdge[];
  /** Notes nothing links to and which link to nothing. */
  readonly orphans: readonly NoteRef[];
  /** Names that are linked to but have never been written. The to-do list, in effect. */
  readonly wanted: readonly { slug: string; label: string; referencedBy: readonly string[] }[];
  readonly rationale: Rationale;
}

export function buildGraph(notes: readonly NoteRef[]): NoteGraph {
  const bySlug = new Map(notes.map((n) => [n.slug, n]));
  const edges: NoteEdge[] = [];

  for (const note of notes) {
    for (const link of parseLinks(note.body)) {
      const toSlug = noteSlug(link.target);
      edges.push({
        fromId: note.id,
        fromSlug: note.slug,
        toSlug,
        toId: bySlug.get(toSlug)?.id ?? null,
        label: link.label,
      });
    }
  }

  const linkedFrom = new Set(edges.filter((e) => e.toId !== null).map((e) => e.fromId));
  const linkedTo = new Set(edges.map((e) => e.toId).filter((id): id is string => id !== null));
  const orphans = notes.filter((n) => !linkedFrom.has(n.id) && !linkedTo.has(n.id));

  const wantedBySlug = new Map<string, { slug: string; label: string; referencedBy: string[] }>();
  for (const edge of edges) {
    if (edge.toId !== null) continue;
    const existing = wantedBySlug.get(edge.toSlug);
    if (existing) existing.referencedBy.push(edge.fromId);
    else wantedBySlug.set(edge.toSlug, { slug: edge.toSlug, label: edge.label, referencedBy: [edge.fromId] });
  }

  const wanted = [...wantedBySlug.values()].sort(
    (a, b) => b.referencedBy.length - a.referencedBy.length || a.slug.localeCompare(b.slug),
  );

  const degree = new Map<string, number>();
  const count = (id: string): void => {
    degree.set(id, (degree.get(id) ?? 0) + 1);
  };
  for (const edge of edges) {
    count(edge.fromId);
    count(edge.toId ?? wantedId(edge.toSlug));
  }

  const nodes: NoteNode[] = [
    ...notes.map((note) => ({
      id: note.id,
      slug: note.slug,
      title: note.title,
      existing: true,
      tags: parseTags(note.body),
      degree: degree.get(note.id) ?? 0,
    })),
    ...wanted.map((name) => ({
      id: wantedId(name.slug),
      slug: name.slug,
      title: name.label,
      existing: false,
      tags: [] as readonly string[],
      degree: degree.get(wantedId(name.slug)) ?? 0,
    })),
  ];

  return {
    nodes,
    edges,
    orphans,
    wanted,
    rationale: rationale(summarise(notes.length, edges.length, orphans.length, wanted.length), [
      { name: 'notes', value: notes.length, weight: 1 },
      { name: 'links', value: edges.length, weight: 1 },
      { name: 'orphans', value: orphans.length, weight: 1 },
      { name: 'wanted', value: wanted.length, weight: 1 },
    ]),
  };
}

function summarise(notes: number, links: number, orphans: number, wanted: number): string {
  if (notes === 0) return 'No notes yet.';
  const parts = [`${notes} note${notes === 1 ? '' : 's'}, ${links} link${links === 1 ? '' : 's'}.`];

  if (wanted > 0) {
    parts.push(
      `${wanted} name${wanted === 1 ? ' is' : 's are'} linked to but not yet written — that is a reading list you made for yourself.`,
    );
  }
  if (orphans > 0) {
    parts.push(
      `${orphans} note${orphans === 1 ? ' is' : 's are'} unconnected to anything else. Not a problem in itself; worth knowing.`,
    );
  }
  return parts.join(' ');
}

/** What links here. The half of a wiki nobody writes by hand and everybody wants. */
export function backlinksOf(graph: NoteGraph, noteId: string): NoteEdge[] {
  return graph.edges.filter((e) => e.toId === noteId);
}

export function outboundOf(graph: NoteGraph, noteId: string): NoteEdge[] {
  return graph.edges.filter((e) => e.fromId === noteId);
}

/** How much text to show around a mention or a backlink. A line, not a paragraph. */
const CONTEXT_LENGTH = 160;

const trimContext = (text: string): string => {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= CONTEXT_LENGTH ? clean : `${clean.slice(0, CONTEXT_LENGTH - 1).trimEnd()}…`;
};

/**
 * The line a link was written on.
 *
 * "What links here" is only half an answer. A list of note titles tells the student that six
 * notes point here and nothing about why any of them do; the sentence around the link is the
 * part they were actually asking for.
 */
export function linkContext(body: string, targetSlug: string): string | null {
  for (const line of body.split('\n')) {
    for (const match of line.matchAll(LINK_PATTERN)) {
      if (noteSlug((match[1] ?? '').trim()) === targetSlug) return trimContext(stripLinks(line));
    }
  }
  return null;
}

export interface Mention {
  readonly id: string;
  readonly title: string;
  readonly context: string;
}

/**
 * Turn the first plain mention of a title into a link, or return null if there is nothing to do.
 *
 * Offered as a button next to the unlinked mentions rather than done automatically. The first
 * occurrence rather than all of them, because a note that says "chain rule" eleven times should
 * not turn into eleven links — one connection is the point, and the rest is noise the student
 * then has to undo by hand.
 */
export function linkFirstMention(body: string, title: string): string | null {
  const masked: [number, number][] = [];
  for (const block of body.matchAll(/```[\s\S]*?```|`[^`\n]*`/g)) {
    if (block.index === undefined) continue;
    masked.push([block.index, block.index + block[0].length]);
  }
  for (const link of body.matchAll(LINK_PATTERN)) {
    if (link.index === undefined) continue;
    masked.push([link.index, link.index + link[0].length]);
  }

  const inMask = maskWalker(masked);
  const needle = title.toLocaleLowerCase('tr');
  const haystack = body.toLocaleLowerCase('tr');
  const letter = /[\p{L}\p{N}]/u;

  for (let from = 0; ; ) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return null;
    from = at + 1;

    if (inMask(at)) continue;
    if (letter.test(at === 0 ? '' : (body[at - 1] ?? ''))) continue;
    if (letter.test(body[at + needle.length] ?? '')) continue;

    const written = body.slice(at, at + needle.length);
    const replacement = written === title ? `[[${title}]]` : `[[${title}|${written}]]`;
    return body.slice(0, at) + replacement + body.slice(at + needle.length);
  }
}

/** True when `needle` appears in `haystack` as a whole word rather than inside a longer one. */
function mentionsWord(haystack: string, needle: string): number {
  if (needle.length === 0) return -1;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) return -1;

    const before = at === 0 ? '' : (haystack[at - 1] ?? '');
    const after = haystack[at + needle.length] ?? '';
    const letter = /[\p{L}\p{N}]/u;
    if (!letter.test(before) && !letter.test(after)) return at;
    from = at + 1;
  }
}

/**
 * Notes that talk about this one without linking to it.
 *
 * Obsidian calls these unlinked mentions and they are the most useful thing it does that a plain
 * folder of text files cannot: the student wrote about the chain rule in four notes before they
 * ever made a note called Chain Rule, and those four are now invisible to the graph. Finding
 * them is a search; showing them next to the backlinks is what turns a pile into a web.
 *
 * Nothing is linked automatically. The student's text is theirs, and a program that quietly
 * edits sentences to improve its own graph has stopped being a notebook.
 */
export function unlinkedMentions(notes: readonly NoteRef[], target: NoteRef): Mention[] {
  const needle = target.title.toLocaleLowerCase('tr').trim();
  if (needle.length < 3) return [];

  const out: Mention[] = [];

  for (const note of notes) {
    if (note.id === target.id) continue;
    if (parseLinks(note.body).some((link) => noteSlug(link.target) === target.slug)) continue;

    const text = plainText(parseMarkdown(note.body));
    const at = mentionsWord(text.toLocaleLowerCase('tr'), needle);
    if (at < 0) continue;

    const from = Math.max(0, at - 60);
    out.push({
      id: note.id,
      title: note.title,
      context: trimContext(`${from > 0 ? '…' : ''}${text.slice(from, at + needle.length + 90)}`),
    });
  }

  return out;
}

// --- what the notes say about the studying ----------------------------------

export interface TopicCoverage {
  readonly nodeId: string;
  /** Notes attached to this topic. */
  readonly notes: number;
  readonly mastery: number;
  readonly hasEvidence: boolean;
}

export interface CoverageReport {
  /** Written about at length and never actually attempted. The gap worth naming. */
  readonly readNotPractised: readonly TopicCoverage[];
  /** Practised with nothing written down. Not wrong, but worth offering. */
  readonly practisedNotWritten: readonly TopicCoverage[];
  readonly rationale: Rationale;
}

/**
 * Where reading and practice have come apart.
 *
 * This is the reason the notes live inside ATLAS rather than beside it. Reading about a topic
 * feels like learning it and is measurably not the same thing — it is the single most common way
 * a student arrives at an exam confident and unprepared. A notes application that cannot see the
 * mastery model cannot say so; this one can.
 */
export function coverage(topics: readonly TopicCoverage[]): CoverageReport {
  const readNotPractised = topics
    .filter((t) => t.notes > 0 && !t.hasEvidence)
    .sort((a, b) => b.notes - a.notes);

  const practisedNotWritten = topics
    .filter((t) => t.notes === 0 && t.hasEvidence)
    .sort((a, b) => a.mastery - b.mastery);

  const parts: string[] = [];
  if (readNotPractised.length > 0) {
    parts.push(
      `${readNotPractised.length} topic${readNotPractised.length === 1 ? ' has' : 's have'} notes but no attempts. Reading about something feels like learning it and is not the same thing.`,
    );
  }
  if (practisedNotWritten.length > 0) {
    parts.push(`${practisedNotWritten.length} practised with nothing written down.`);
  }
  if (parts.length === 0) parts.push('Reading and practice are in step.');

  return {
    readNotPractised,
    practisedNotWritten,
    rationale: rationale(parts.join(' '), [
      { name: 'read not practised', value: readNotPractised.length, weight: 1 },
      { name: 'practised not written', value: practisedNotWritten.length, weight: 1 },
    ]),
  };
}
