/**
 * Cards made for the student, from the week's own material.
 *
 * For every topic the class has reached, ATLAS reads what there is about it — the pages of the
 * lecturer's notes the week's reading covers, the class photos filed under that course and week,
 * the student's own notes on the topic — and writes flashcards from it: the definitions, the
 * statements of theorems with their conditions, the formulas, the steps of a method. One fact per
 * card, the front asking for exactly what the back holds.
 *
 * What it will not do:
 *   - turn an exercise or a worked problem into a card ("find the roots of…"): that is practice,
 *     not something to recall, and Practice has it;
 *   - write a card about anything that is not in the sources it was given;
 *   - read the same sources twice: a topic is read again only when something was added to it (a new
 *     photo, a new note, a reading that grew).
 *
 * Runs as a background job, a few topics at a time, the current week first and then back through
 * the term; each new week is picked up as the class reaches it. Cards arrive as new cards, so the
 * daily allowance of new cards paces them. Lecturers' names are taken out before anything is sent.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError, type AiTask } from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { readingPlanFor } from './study.ts';
import { bestPageText } from './ocr.ts';
import { nameScrubber } from './prediction.ts';
import { createCard } from './cards.ts';
import { MATH_NOTATION } from './notation.ts';
import { num } from './util.ts';

/** What one read sends: enough for a week's notes, small enough for a local model to answer in time. */
const MAX_SOURCE_CHARS = 9_000;
const MAX_CARDS = 8;

interface Source {
  readonly key: string;
  readonly label: string;
  readonly text: string;
  readonly documentId: string | null;
  readonly page: number | null;
}

export interface HarvestTopic {
  readonly nodeId: string;
  readonly title: string;
  readonly courseId: string;
  readonly course: string;
  readonly weekNo: number | null;
  /** Never read, or read and since changed. */
  readonly pending: boolean;
  readonly cards: number;
  readonly lastAt: string | null;
  readonly lastOutcome: string | null;
}

export interface HarvestView {
  readonly topics: readonly HarvestTopic[];
  readonly pending: number;
  readonly made: number;
  /** Cards ATLAS made that are still in the deck. */
  readonly inDeck: number;
  readonly thisWeek: readonly { readonly course: string; readonly weekNo: number }[];
}

export interface TopicRef {
  nodeId: string;
  title: string;
  courseId: string;
  course: string;
  weekNo: number | null;
  classWeek: number;
}

/** Every topic the class has reached, the current week of each course first, then back through the term. */
export function reachedTopics(app: AtlasApp): TopicRef[] {
  const pace = new Map(classPace(app).map((p) => [p.courseId, p]));
  const out: TopicRef[] = [];
  for (const course of app.store.repo('course').findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })) {
    if (num(course.archived) === 1) continue;
    const classWeek = Math.max(pace.get(String(course.id))?.classWeek ?? 0, 0);
    for (const t of listTopics(app, String(course.id))) {
      if (t.nodeId === null || t.weekNo === null || t.weekNo > classWeek) continue;
      out.push({ nodeId: String(t.nodeId), title: t.title, courseId: String(course.id), course: String(course.code ?? course.title), weekNo: t.weekNo, classWeek });
    }
  }
  // This week's topics first (in every course), then last week's, and so on.
  return out.sort((a, b) => a.classWeek - (a.weekNo ?? 0) - (b.classWeek - (b.weekNo ?? 0)) || a.course.localeCompare(b.course));
}

interface SourceRef {
  readonly key: string;
  readonly label: string;
  readonly load: () => string | null;
  readonly documentId: string | null;
  readonly page: number | null;
}

/**
 * What there is to read on a topic, without reading it: the reading's pages, the week's class
 * photos, the student's notes. Cheap — the status of every topic is worked out from these, and the
 * text is only loaded when a topic is actually read.
 */
function sourceRefs(app: AtlasApp, topic: TopicRef): SourceRef[] {
  const refs: SourceRef[] = [];

  const plan = readingPlanFor(app, topic.courseId, topic.nodeId);
  for (const part of plan?.parts ?? []) {
    for (let page = part.firstPage; page <= part.lastPage && page < part.firstPage + 40; page++) {
      refs.push({ key: `p:${part.documentId}:${page}`, label: `${part.filename} p. ${page}`, load: () => bestPageText(app, part.documentId, page), documentId: part.documentId, page });
    }
  }

  if (topic.weekNo !== null) {
    for (const photo of app.store.db.all<{ id: string; document_id: string; updated_at: string }>(
      `SELECT id, document_id, updated_at FROM capture
        WHERE deleted_at IS NULL AND state = 'sorted' AND course_id = ? AND week_no = ?
          AND (kind IS NULL OR kind IN ('notes', 'book_page', 'other'))`,
      [topic.courseId, topic.weekNo],
    )) {
      refs.push({ key: `c:${photo.id}:${photo.updated_at}`, label: `class photo (week ${topic.weekNo})`, load: () => bestPageText(app, photo.document_id, 1), documentId: photo.document_id, page: 1 });
    }
  }

  for (const note of app.store.db.all<{ id: string; title: string; body: string; updated_at: string }>(
    `SELECT id, title, body, updated_at FROM note WHERE deleted_at IS NULL AND node_id = ?`,
    [topic.nodeId],
  )) {
    refs.push({ key: `n:${note.id}:${note.updated_at}`, label: `your note "${note.title}"`, load: () => note.body.replace(/!\[[^\]\n]*\]\([^)]*\)/g, ' '), documentId: null, page: null });
  }
  return refs;
}

/** The text of each source, read now; the ones with too little on them left out. */
function loadSources(refs: readonly SourceRef[]): Source[] {
  const out: Source[] = [];
  for (const ref of refs) {
    const text = ref.load()?.trim() ?? '';
    if (text.length > 30) out.push({ key: ref.key, label: ref.label, text, documentId: ref.documentId, page: ref.page });
  }
  return out;
}

/**
 * What the lecturer gave for a topic, as text a model can be shown: the reading's pages, the week's
 * photos, the student's notes — lecturers' names taken out, cut to `maxChars`. Null when there is
 * nothing legible yet. `hash` changes when something is added to the topic.
 */
export function topicMaterial(app: AtlasApp, nodeId: string, maxChars = MAX_SOURCE_CHARS): { topic: TopicRef; text: string; hash: string } | null {
  const topic = reachedTopics(app).find((t) => t.nodeId === nodeId) ?? fallbackTopic(app, nodeId);
  if (!topic) return null;
  const refs = sourceRefs(app, topic);
  const sources = loadSources(refs);
  if (sources.length === 0) return null;
  const scrub = nameScrubber(app, topic.courseId);
  let budget = maxChars;
  const parts: string[] = [];
  for (const source of sources) {
    if (budget <= 200) break;
    const text = scrub(source.text).slice(0, budget);
    budget -= text.length;
    parts.push(`SOURCE ${parts.length + 1} — ${source.label}:\n"""\n${text}\n"""`);
  }
  return { topic, text: parts.join('\n\n'), hash: hashOf(refs) };
}

const hashOf = (sources: readonly { key: string }[]): string =>
  createHash('sha256').update(sources.map((s) => s.key).sort().join('\n')).digest('hex').slice(0, 32);

/**
 * Cheap on purpose (screens ask often, and working out every reading plan takes seconds): whether a
 * topic's course has a file, its week a filed photo, or the topic a note — and when each was newest.
 */
export function materialIndex(app: AtlasApp) {
  const newestFile = new Map(
    app.store.db
      .all<{ course_id: string; at: string }>(`SELECT course_id, MAX(updated_at) AS at FROM document WHERE deleted_at IS NULL AND course_id IS NOT NULL GROUP BY course_id`)
      .map((r) => [r.course_id, r.at]),
  );
  const newestPhoto = new Map(
    app.store.db
      .all<{ k: string; at: string }>(`SELECT course_id || '|' || week_no AS k, MAX(updated_at) AS at FROM capture WHERE deleted_at IS NULL AND state = 'sorted' AND course_id IS NOT NULL GROUP BY course_id, week_no`)
      .map((r) => [r.k, r.at]),
  );
  const newestNote = new Map(
    app.store.db
      .all<{ node_id: string; at: string }>(`SELECT node_id, MAX(updated_at) AS at FROM note WHERE deleted_at IS NULL AND node_id IS NOT NULL GROUP BY node_id`)
      .map((r) => [r.node_id, r.at]),
  );
  const has = (t: TopicRef): boolean =>
    newestFile.has(t.courseId) || newestPhoto.has(`${t.courseId}|${t.weekNo}`) || newestNote.has(t.nodeId);
  return { newestFile, newestPhoto, newestNote, has };
}

export function harvestView(app: AtlasApp): HarvestView {
  const runs = app.store.db.all<{ node_id: string; source_hash: string; made: number; outcome: string; harvested_at: string }>(
    `SELECT node_id, source_hash, made, outcome, harvested_at FROM card_harvest WHERE deleted_at IS NULL ORDER BY harvested_at`,
  );
  const last = new Map<string, (typeof runs)[number]>();
  const made = new Map<string, number>();
  for (const r of runs) {
    last.set(r.node_id, r);
    made.set(r.node_id, (made.get(r.node_id) ?? 0) + num(r.made));
  }
  const reached = reachedTopics(app);

  // A topic is waiting when it was never read, or when its course has a file, its week a photo or
  // the topic a note that is newer than the last read. The read itself checks exactly what changed.
  const { newestFile, newestPhoto, newestNote, has: hasMaterial } = materialIndex(app);

  const topics = reached.map((t): HarvestTopic => {
    const l = last.get(t.nodeId);
    const since = l?.harvested_at ?? '';
    const newer = (at: string | undefined) => at !== undefined && at > since;
    const pending = !l ? hasMaterial(t) : newer(newestFile.get(t.courseId)) || newer(newestPhoto.get(`${t.courseId}|${t.weekNo}`)) || newer(newestNote.get(t.nodeId));
    return {
      nodeId: t.nodeId,
      title: t.title,
      courseId: t.courseId,
      course: t.course,
      weekNo: t.weekNo,
      pending,
      cards: made.get(t.nodeId) ?? 0,
      lastAt: l?.harvested_at ?? null,
      lastOutcome: l?.outcome ?? null,
    };
  });
  const inDeck = num(app.store.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM card WHERE deleted_at IS NULL AND auto_from IS NOT NULL`)?.n);
  const thisWeek = [...new Map(reached.filter((t) => t.weekNo === t.classWeek).map((t) => [t.course, { course: t.course, weekNo: t.classWeek }])).values()];
  return {
    topics,
    pending: topics.filter((t) => t.pending).length,
    made: topics.reduce((sum, t) => sum + t.cards, 0),
    inDeck,
    thisWeek,
  };
}

const cardsSchema = z.object({
  cards: z
    .array(
      z.object({
        front: z.string().min(5).max(400),
        back: z.string().min(1).max(1500),
        kind: z.enum(['definition', 'theorem', 'formula', 'method', 'fact']).catch('fact'),
        source: z.number().int().min(1).max(200).nullable().catch(null),
      }),
    )
    .max(MAX_CARDS * 2),
});

/** Read one topic's sources and write its cards. */
export async function harvestTopic(app: AtlasApp, nodeId: string): Promise<Result<{ made: number; outcome: string }, AtlasError>> {
  const topic = reachedTopics(app).find((t) => t.nodeId === nodeId) ?? fallbackTopic(app, nodeId);
  if (!topic) return err(atlasError('not_found', 'no such topic'));
  const refs = sourceRefs(app, topic);
  const hash = hashOf(refs);
  if (refs.length === 0) {
    // Recorded, so the topic is not tried again until something is added to it.
    app.store.repo('card_harvest').insert(systemContext(app.now), { node_id: nodeId, course_id: topic.courseId, week_no: topic.weekNo, source_hash: hash, sources: 0, made: 0, outcome: 'nothing to read yet', harvested_at: app.now } as never);
    return ok({ made: 0, outcome: 'nothing to read yet' });
  }
  if (app.store.db.get(`SELECT 1 AS x FROM card_harvest WHERE node_id = ? AND source_hash = ?`, [nodeId, hash])) {
    return ok({ made: 0, outcome: 'already read' });
  }
  const sources = loadSources(refs);
  if (sources.length === 0) {
    // Pages with nothing legible on them yet (a scan not read): recorded, so they are not tried every run.
    app.store.repo('card_harvest').insert(systemContext(app.now), { node_id: nodeId, course_id: topic.courseId, week_no: topic.weekNo, source_hash: hash, sources: 0, made: 0, outcome: 'nothing legible yet', harvested_at: app.now } as never);
    return ok({ made: 0, outcome: 'nothing legible yet' });
  }

  const scrub = nameScrubber(app, topic.courseId);
  let budget = MAX_SOURCE_CHARS;
  const shown: { n: number; source: Source; text: string }[] = [];
  for (const source of sources) {
    if (budget <= 200) break;
    const text = scrub(source.text).slice(0, budget);
    budget -= text.length;
    shown.push({ n: shown.length + 1, source, text });
  }

  const existing = app.store.db
    .all<{ front: string }>(`SELECT front FROM card WHERE deleted_at IS NULL AND node_id = ? LIMIT 60`, [nodeId])
    .map((r) => r.front);

  const task: AiTask<z.infer<typeof cardsSchema>> = {
    kind: 'generate_question',
    schema: cardsSchema,
    messages: [
      {
        role: 'user',
        content: [
          `Write Anki flashcards for a university student, on one topic of their course: "${topic.title}" (${topic.course}, week ${topic.weekNo ?? '?'}).`,
          'The material below is what their lecturer actually gave them for it — pages of the notes, photos of the',
          'board, the student\'s own notes. Make cards ONLY from what is stated in it.',
          '',
          'What makes a card:',
          '- a definition (front: "Define …" / "What is …?"; back: the definition, complete, with every condition);',
          '- the statement of a theorem, proposition or lemma (front: "State …" naming it by what it is about; back: the',
          '  hypotheses and the conclusion — never drop a condition);',
          '- a formula or identity (front: what it is for; back: the formula);',
          '- the steps of a method (front: "How do you …?"; back: the steps, short);',
          '- a key fact, remark or list of facts under a heading (front: "State the facts about <the subject>" — name the',
          '  subject from what the items say, and how many there are; back: the facts);',
          '- a key term in use, one or two per topic (front: a real sentence or short case from the material with the',
          '  term left out as ___ — "Which term fills the gap: …"; back: the term, and one line on why it fits). A word',
          '  is learned in use, so this card is the term met inside its subject, not beside its definition.',
          '',
          'Rules:',
          '- Never make a card out of an exercise, an example to work, or a problem ("Find the roots of…", "Solve…",',
          '  "Show that…" with specific numbers). Those are practice, not things to recall. Skip them entirely.',
          '- One idea per card. The front must not give away what the back says. Short fronts (at most 25 words).',
          '- The text was extracted from PDFs and photos, and mathematics often comes out damaged: subscripts and',
          '  superscripts dropped ("a, a, ..., a" for $a_0, a_1, \\ldots, a_n$), symbols missing, fractions flattened.',
          '  Write every formula as it really is in standard mathematics — restore what the extraction lost. If you',
          '  cannot be sure what a damaged formula said, leave that card out rather than guess.',
          `- At most ${MAX_CARDS} cards: the ones most worth remembering for the exam. Fewer is fine; none is fine if the`,
          '  material holds nothing to recall.',
          '- Write in the language the material is in — the front too: "Define", "State", "What is" above only show the',
          '  kind of question; for Turkish material write "… nedir?", "…ı tanımla.", "… aşamaları nelerdir?". Mathematics in',
          '  LaTeX between single dollar signs.',
          '- "source": the number of the source the card comes from.',
          ...(existing.length > 0 ? ['', 'Cards the student already has on this topic — do not repeat them:', ...existing.map((f) => `- ${f.slice(0, 160)}`)] : []),
          '',
          MATH_NOTATION,
          '',
          ...shown.flatMap((s) => [`SOURCE ${s.n} — ${s.source.label}:`, '"""', s.text, '"""', '']),
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };

  const answered = await app.ai.run(task);
  if (isErr(answered)) return answered;

  // A second reader: each card checked as mathematics before it goes in the deck.
  const checked = await checkCards(app, topic.title, answered.value.data.cards.slice(0, MAX_CARDS));

  let made = 0;
  for (const card of checked) {
    const front = card.front.trim();
    const back = card.back.trim();
    // A problem with numbers in it is practice, not recall — however it was labelled.
    if (/^(find|solve|compute|calculate|evaluate|show that|prove that|determine)\b/i.test(front) && /\d/.test(front)) continue;
    const from = card.source !== null ? shown.find((s) => s.n === card.source)?.source : undefined;
    const created = createCard(app, {
      front,
      back,
      origin: 'quote',
      courseId: topic.courseId,
      nodeId,
      ...(from?.documentId ? { sourceDocumentId: from.documentId, sourcePage: from.page } : {}),
    });
    if (isErr(created)) continue;
    app.store.db.run(`UPDATE card SET auto_from = ? WHERE id = ?`, [`harvest:week-${topic.weekNo ?? 0}`, created.value.id]);
    made++;
  }

  const outcome = made === 0 ? 'nothing worth a card' : `${made} card${made === 1 ? '' : 's'}`;
  app.store.repo('card_harvest').insert(systemContext(app.now), {
    node_id: nodeId,
    course_id: topic.courseId,
    week_no: topic.weekNo,
    source_hash: hash,
    sources: sources.length,
    made,
    outcome,
    harvested_at: app.now,
  } as never);
  return ok({ made, outcome });
}

const checkSchema = z.object({
  verdicts: z.array(
    z.object({
      n: z.number().int().min(1).max(50),
      keep: z.boolean(),
      front: z.string().max(400).nullable().catch(null),
      back: z.string().max(1500).nullable().catch(null),
    }),
  ),
});

type Drafted = z.infer<typeof cardsSchema>['cards'][number];

/**
 * Every drafted card read again as mathematics: a statement that is wrong, garbled or missing a
 * hypothesis is corrected, and one that cannot be put right is dropped. When the check itself cannot
 * run, the drafts are kept only if none of them shows the usual marks of a damaged extraction.
 */
async function checkCards(app: AtlasApp, topic: string, cards: readonly Drafted[]): Promise<Drafted[]> {
  if (cards.length === 0) return [];
  const task: AiTask<z.infer<typeof checkSchema>> = {
    kind: 'grade_steps',
    schema: checkSchema,
    messages: [
      {
        role: 'user',
        content: [
          `These flashcards were drafted for a university course, topic "${topic}", from text extracted`,
          'from PDFs, where formulas are often damaged. Check each card as an expert in the subject would:',
          '- Is the back true, complete and correctly stated (every condition present, every fact, name and formula right)?',
          '- Does the front ask for exactly what the back gives, without giving it away?',
          'For each card answer with its number n and keep: true or false. If it is right, keep it (front and back null).',
          'If it can be put right with certainty, keep it and give the corrected front and/or back. If it is wrong and',
          'you cannot be certain of the correct statement, or it is a problem to solve rather than something to recall,',
          'keep: false. Mathematics in LaTeX between single dollar signs.',
          '',
          MATH_NOTATION,
          '',
          ...cards.flatMap((c, i) => [`CARD ${i + 1}`, `FRONT: ${c.front}`, `BACK: ${c.back}`, '']),
        ].join('\n'),
      },
    ],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
  };
  const result = await app.ai.run(task);
  if (isErr(result)) return cards.filter((c) => !damaged(c.back) && !damaged(c.front));
  const out: Drafted[] = [];
  for (const [i, card] of cards.entries()) {
    const verdict = result.value.data.verdicts.find((v) => v.n === i + 1);
    if (!verdict || !verdict.keep) continue;
    const fixed = { ...card, front: verdict.front?.trim() || card.front, back: verdict.back?.trim() || card.back };
    if (!damaged(fixed.back)) out.push(fixed);
  }
  return out;
}

/** The marks a damaged extraction leaves: a symbol repeated without its indices, an equation with nothing on one side. */
function damaged(text: string): boolean {
  return /\b([a-zA-Z]), \1, (\\ldots|\.\.\.|…), \1\b/.test(text) || /=\s*\$?\s*$/.test(text.trim()) || /\$\s*\$/.test(text);
}

function fallbackTopic(app: AtlasApp, nodeId: string): TopicRef | null {
  for (const course of app.store.repo('course').findAll()) {
    const t = listTopics(app, String(course.id)).find((x) => String(x.nodeId) === nodeId);
    if (t) return { nodeId, title: t.title, courseId: String(course.id), course: String(course.code ?? course.title), weekNo: t.weekNo, classWeek: t.weekNo ?? 0 };
  }
  return null;
}

/**
 * The background job: read the pending topics, the current week first, until the time is up or a
 * model is not there. Returns a line for the job log.
 */
export async function harvestPending(app: AtlasApp, options: { budgetMs?: number; onlyThisWeek?: boolean } = {}): Promise<string> {
  // Wall-clock time: the budget is how long this run may take, not a time on the app's calendar.
  const started = Date.now();
  const budget = options.budgetMs ?? 20 * 60_000;
  const view = harvestView(app);
  const thisWeek = new Map(view.thisWeek.map((w) => [w.course, w.weekNo]));
  const queue = view.topics.filter((t) => t.pending && (!options.onlyThisWeek || thisWeek.get(t.course) === t.weekNo));
  let made = 0;
  let read = 0;
  let failedInARow = 0;
  let lastFailure = '';
  for (const topic of queue) {
    if (Date.now() - started > budget) break;
    const result = await harvestTopic(app, topic.nodeId);
    if (isErr(result)) {
      // One slow or failed topic is skipped (it stays waiting for the next run); two in a row
      // means no model is answering, and there is no point going on now.
      lastFailure = result.error.message;
      if (++failedInARow >= 2) return `${read} topic(s) read, ${made} card(s) made; stopped: ${lastFailure}`;
      continue;
    }
    failedInARow = 0;
    read++;
    made += result.value.made;
  }
  return queue.length === 0 ? 'nothing new to read' : `${read} of ${queue.length} topic(s) read, ${made} card(s) made${lastFailure ? ` (one skipped: ${lastFailure})` : ''}`;
}
