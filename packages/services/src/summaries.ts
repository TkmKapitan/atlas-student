/**
 * A topic's summary, written from the topic's own material.
 *
 * The one-page sheet a good classmate would hand over before an exam: the definitions with their
 * conditions, the results with their hypotheses, the methods step by step, the mistakes people
 * make — taken from what this topic actually has (the lecturer's note pages the week covers, the
 * class photos, the student's own notes), never from what a model happens to know about the
 * subject. Lecturers' names are taken out before anything is sent.
 *
 * Kept per topic, per set of sources and per language: asked again only when the material grew or
 * the student wants another, and shown with a line saying that a model wrote it and the book is
 * what to trust.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { topicMaterial } from './card-harvest.ts';
import { MATH_NOTATION } from './notation.ts';

export type SummaryLang = 'tr' | 'en';

export interface TopicSummaryView {
  readonly nodeId: string;
  readonly title: string | null;
  readonly course: string | null;
  /** Markdown with $…$ mathematics; null when none has been written. */
  readonly text: string | null;
  readonly madeAt: string | null;
  /** Written from material that has since grown: worth writing again. */
  readonly stale: boolean;
  /** Whether there is anything to write one from. */
  readonly hasMaterial: boolean;
}

export const summaryLang = z.enum(['tr', 'en']).catch('en');

const MAX_SUMMARY_CHARS = 12_000;

interface Row {
  readonly text: string;
  readonly source_hash: string;
  readonly made_at: string;
}

function latest(app: AtlasApp, nodeId: string, lang: SummaryLang): Row | null {
  return (
    app.store.db.get<Row>(
      `SELECT text, source_hash, made_at FROM topic_summary WHERE node_id = ? AND lang = ? AND deleted_at IS NULL ORDER BY made_at DESC LIMIT 1`,
      [nodeId, lang],
    ) ?? null
  );
}

export function topicSummary(app: AtlasApp, nodeId: string, lang: SummaryLang): TopicSummaryView {
  const material = topicMaterial(app, nodeId);
  const row = latest(app, nodeId, lang);
  return {
    nodeId,
    title: material?.topic.title ?? null,
    course: material?.topic.course ?? null,
    text: row?.text ?? null,
    madeAt: row?.made_at ?? null,
    stale: row !== null && material !== null && row.source_hash !== material.hash,
    hasMaterial: material !== null,
  };
}

/** Write one now (again, when one exists): the model is asked, the answer kept. */
export async function makeTopicSummary(app: AtlasApp, nodeId: string, lang: SummaryLang): Promise<Result<TopicSummaryView, AtlasError>> {
  const material = topicMaterial(app, nodeId);
  if (!material) {
    return err(atlasError('insufficient_evidence', 'this topic has nothing to summarise yet — no note pages, class photos or notes are filed under it'));
  }
  const language = lang === 'tr' ? 'Turkish' : 'English';
  const answered = await app.ai.text(
    'explain_concept',
    [
      {
        role: 'user',
        content: [
          `Write a study summary of the topic "${material.topic.title}" of the university course "${material.topic.course}",`,
          'the way a careful classmate writes one page before an exam. Use ONLY the sources below: nothing that is',
          'not in them, no examples of your own. If the sources are thin, say so in one line rather than filling in.',
          '',
          'Sections, as Markdown "##" headings, leaving out any the sources give nothing for:',
          '  - Definitions — each exactly as the sources state it, with every condition.',
          '  - Results — theorems, laws, principles, formulas, with their hypotheses or conditions; processes in their order.',
          '  - Methods — the steps of each technique the sources teach.',
          '  - Watch out — the mistakes and special cases the sources point at.',
          'Bullets, not paragraphs. At most 350 words.',
          `Write in ${language}; keep the sources' own terms and symbols.`,
          MATH_NOTATION,
          '',
          material.text,
        ].join('\n'),
      },
    ],
    { requires: [], sensitivity: ['coursework'], minQuality: 0.6 },
  );
  if (isErr(answered)) return answered;

  const text = answered.value.text
    .replace(/\r\n/g, '\n')
    .replace(/^```(?:markdown|md)?\n/, '')
    .replace(/\n```\s*$/, '')
    .trim()
    .slice(0, MAX_SUMMARY_CHARS);
  if (text.length < 40) return err(atlasError('provider_error', 'the model did not write a usable summary — try again'));

  const made = app.store.repo('topic_summary').insert(systemContext(app.now), {
    node_id: nodeId,
    course_id: material.topic.courseId,
    lang,
    source_hash: material.hash,
    text,
    made_at: app.now,
  } as never);
  if (isErr(made)) return made;
  return ok(topicSummary(app, nodeId, lang));
}
