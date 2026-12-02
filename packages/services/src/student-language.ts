/**
 * The language the student reads ATLAS in, so what a model writes *to* them — feedback on an
 * answer, the weekly review — comes in it too. The window says which, whenever it starts or the
 * student switches; the core keeps it. Material made *from* the course (cards, questions, lessons)
 * is not changed by it: a course taught in English is studied in English.
 */

import { z } from 'zod';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';

const KEY = 'ui.lang';
export type StudentLang = 'en' | 'tr';

export function studentLang(app: AtlasApp): StudentLang {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  try {
    return row && JSON.parse(row.value_json) === 'tr' ? 'tr' : 'en';
  } catch {
    return 'en';
  }
}

export function setStudentLang(app: AtlasApp, raw: unknown): Result<{ lang: StudentLang }, AtlasError> {
  const parsed = z.object({ lang: z.enum(['en', 'tr']) }).safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'lang is en or tr'));
  if (studentLang(app) !== parsed.data.lang) {
    app.store.db.run(
      `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      [KEY, JSON.stringify(parsed.data.lang), app.now],
    );
  }
  return ok({ lang: parsed.data.lang });
}

/** The line a prompt ends with, for the sentences the student will read. */
export function replyIn(app: AtlasApp): string {
  return studentLang(app) === 'tr'
    ? 'Write every sentence the student will read in Turkish, speaking to them informally (sen, never siz); keep mathematical notation, and the technical terms of the course as its own material writes them.'
    : 'Write in English.';
}
